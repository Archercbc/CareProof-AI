import { scopeLabels } from '../shared/access.js';
import type {
  AuthorizedSnapshot,
  ChatResult,
  ClinicalAgentAction,
  ClinicalAgentRequest,
  ClinicalAgentResult,
  ClinicalBrief,
  ClinicalHighlight,
  Link,
  Review,
} from '../shared/access.js';
import {
  CLINICAL_FOCUS_KEYS,
  type ClinicalFocusKey,
} from '../shared/clinical.js';
import { buildClinicalIndicatorReport } from '../shared/clinicalIndicators.js';
import type { CareStatus, DemoSnapshot, MedicationItem, Session } from '../shared/demo.js';
import { buildMedicalViewpoint, buildMedicationContext } from '../shared/medications.js';
import type { ReminderDraft } from '../shared/reminders.js';
import { planSummary, selectPlanScopeSessions, summarizeSessionStats } from '../shared/sessionStats.js';
import { proposeReminder } from './chat-reminder.js';

// 摘要層：保留運動量與強度，移除逐分鐘取樣、心率與來源；居服員另可看運動前後量測
function summary(session: Session, keepVitals = false): Session {
  return {
    ...session,
    samples: [],
    source: '',
    conditions: '',
    avgBpm: null,
    peakBpm: null,
    strength: [],
    before: keepVitals ? session.before : null,
    after: keepVitals ? session.after : null,
  };
}

// 長輩本人可看自己的完整曲線，但不顯示專業量測條件
function elderChart(session: Session): Session {
  return { ...session, conditions: '' };
}

function maskMedicationForSummary(item: MedicationItem): MedicationItem {
  return {
    ...item,
    name: item.categoryLabel,
    genericName: null,
    dose: null,
    frequency: null,
    scheduledTimes: [],
    indication: null,
    prescribedBy: null,
    masked: true,
  };
}

function stripPrescriberForCare(item: MedicationItem): MedicationItem {
  return {
    ...item,
    prescribedBy: null,
  };
}

export function project(snapshot: DemoSnapshot, owner: boolean, link: Link | null, reviews: Review[]): AuthorizedSnapshot {
  const scopes = new Set(link?.scopes);
  const role = owner ? 'elder' : link?.account.role;
  const family = !owner && role === 'family';
  const exercise = owner || scopes.has('exercise-summary');
  const clinicalHistory = !family && scopes.has('version-verify');
  const workflow = !family && scopes.has('care-workflow');
  const basicStatus = scopes.has('care-status');
  const detail = !family && scopes.has('exercise-detail');
  const history = !family && scopes.has('care-history');
  // 家屬須具備運動摘要與照護狀態；非家屬角色則至少具備運動摘要、居服工作或照護歷程之一。
  const combined = owner || (family ? (exercise && basicStatus) : (exercise || workflow || history));
  const visibleSessions = !exercise ? [] : detail
    ? snapshot.sessions
    : owner
      ? snapshot.sessions.map(elderChart)
      : snapshot.sessions.map((session) => summary(session, workflow));
  const agentRole = owner ? 'elder' : link?.account.role;

  // 用藥與服藥紀錄嚴格採顯式白名單（未列於白名單一律不回傳，維持 undefined）
  let medications: MedicationItem[] | undefined;
  let medicationLogs: DemoSnapshot['medicationLogs'];
  if (owner) {
    medications = snapshot.medications;
    medicationLogs = snapshot.medicationLogs;
  } else if (role === 'medical' && scopes.has('exercise-detail')) {
    medications = snapshot.medications;
    medicationLogs = snapshot.medicationLogs;
  } else if (role === 'medical' && scopes.has('exercise-summary')) {
    medications = snapshot.medications?.map(maskMedicationForSummary);
    medicationLogs = undefined;
  } else if (role === 'care' && scopes.has('care-workflow')) {
    medications = snapshot.medications?.map(stripPrescriberForCare);
    medicationLogs = snapshot.medicationLogs;
  }

  let newRecordsSinceReview: { sessions: number; medicationLogs: number } | undefined;
  if (clinicalHistory && reviews.length > 0) {
    const latestReview = reviews[0];
    const snapSessions = latestReview.sessionCount ?? 0;
    const snapMedLogs = latestReview.medLogCount ?? 0;
    if (snapSessions > 0 || snapMedLogs > 0) {
      const diffSessions = Math.max(0, snapshot.sessions.length - snapSessions);
      const diffMedLogs = Math.max(0, (snapshot.medicationLogs?.length ?? 0) - snapMedLogs);
      if (diffSessions > 0 || diffMedLogs > 0) {
        newRecordsSinceReview = { sessions: diffSessions, medicationLogs: diffMedLogs };
      }
    }
  }

  return {
    person: snapshot.person,
    scenarioSessionId: exercise ? snapshot.scenarioSessionId : '',
    familyReportThrough: exercise ? snapshot.familyReportThrough : '',
    ...(family ? { familyCanViewCareStatus: basicStatus } : {}),
    versionSessionId: exercise ? snapshot.versionSessionId : '',
    followUpSessionId: owner || workflow || detail ? snapshot.followUpSessionId : '',
    sessions: visibleSessions,
    plan: exercise ? snapshot.plan : null,
    baselines: owner || detail ? snapshot.baselines : [],
    alerts: !combined ? [] : snapshot.alerts.map((alert) => owner || workflow || detail || history ? alert : { ...alert, rule: '', detail: '' }),
    intake: exercise ? snapshot.intake : [],
    agentLog: !combined ? [] : workflow || history ? snapshot.agentLog : snapshot.agentLog.filter(({ agent }) => agent === agentRole),
    task: owner || workflow ? snapshot.task : basicStatus && snapshot.task
      ? { id: '', status: snapshot.task.status, report: '', owner: '', due: '' }
      : null,
    help: owner || workflow ? snapshot.help : link?.notifications && snapshot.help
      ? { status: snapshot.help.status, recipient: '' }
      : null,
    timeline: history ? snapshot.timeline : [],
    versions: clinicalHistory ? snapshot.versions : [],
    ...(clinicalHistory ? { reviews } : {}),
    ...(newRecordsSinceReview ? { newRecordsSinceReview } : {}),
    ...(medications !== undefined ? { medications } : {}),
    ...(medicationLogs !== undefined ? { medicationLogs } : {}),
  };
}

const statusReplies: Record<CareStatus, string> = {
  pending: '本人回報已登記，正在等候居服員接手。',
  accepted: '居服員已接手處理回報。',
  adjusted: '居服員已記錄處理情形，下一場活動後會再回訪。',
  followup: '居服員已完成回訪，正在等候確認結案。',
  closed: '居服員已完成回訪並結案。',
};

function smallTalk(message: string, name: string): ChatResult {
  const chat = (reply: string): ChatResult => ({ intent: 'chat', reply });
  if (/孤單|寂寞|沒人陪/.test(message)) return chat('我可以陪你聊一會兒。想說說今天的心情，還是想聽個小笑話？');
  if (/不開心|不高興|難過|心情.{0,3}(差|不好|低落)|煩惱|擔心/.test(message)) {
    return chat('聽起來今天有點不好過。你可以慢慢說，我在聽。');
  }
  if (/開心|高興|快樂|好心情|心情.{0,3}(好|不錯)/.test(message)) {
    return chat('聽到你很開心，真好！今天有什麼事讓你笑了呢？');
  }
  if (/無聊|笑話/.test(message)) return chat('小明問阿公：「你怎麼每天都在看日曆？」阿公說：「我在等放假的日子翻過來啊！」');
  if (/謝謝|感謝/.test(message)) return chat('不客氣！下次想聊聊，隨時可以來找我。');
  if (/晚安|再見|掰掰/.test(message)) return chat('很高興和你聊了一會兒，祝你休息得舒服。我們下次再聊！');
  if (/你好|您好|哈囉|哈啰|早安|午安|嗨|你是誰|hello/i.test(message)) {
    return chat(`${name}，你好！我是照護小幫手。今天心情怎麼樣？`);
  }
  if (/聊|陪我/.test(message)) return chat('好呀，我們聊聊。今天過得怎麼樣？有開心的事，或是有點煩心，都可以跟我說。');
  return { intent: 'scope', reply: '這句我還沒聽懂。可以跟我聊聊心情，或問我怎麼看提醒和運動紀錄。' };
}

export function chatReply(
  message: string, snapshot: AuthorizedSnapshot, owner: boolean, link: Link | null, pendingReminder?: ReminderDraft,
): ChatResult {
  if (/求助|需要幫忙|救命|不適|不舒服|頭暈|頭痛|胸口?(?:很|好|有點)?[痛悶]|肚子痛|[跌摔]倒|昏倒|呼吸困難|(?:不能|無法)呼吸|喘不過氣|很喘/.test(message)) {
    return {
      intent: 'help',
      reply: owner
        ? '需要緊急協助時，請直接撥打 119。要通知照護人員，請按「回到求助」，再按「我需要幫忙」。'
        : '長輩可以從自己的工作區發出站內求助。若需緊急協助，請直接聯繫當地緊急服務。',
    };
  }
  if (/分享|授權|隱私|權限|診斷|處方|治療|原始資料|病情|正常/.test(message) || (!owner && message.includes('藥'))) {
    return {
      intent: 'scope',
      reply: owner
        ? '你可以在照護團隊查看分享對象、範圍及到期日。運動摘要提供完成時間及資料缺測資訊，身體不適或醫療問題請聯繫專業人員。'
        : '你目前可查閱：' + (link?.scopes.map((scope) => scopeLabels[scope]).join('、') ?? '無有效授權') + '。',
    };
  }
  if (owner) {
    if (message.includes('藥') && (!/提醒|通知/.test(message) || /劑量|幾顆|幾粒|幾次|多少|補吃|漏服|停藥|副作用|吃過|吃了/.test(message))) {
      return { intent: 'scope', reply: '我無法確認你是否吃過藥。用藥請依照藥袋指示，有疑問請問藥師或醫師。' };
    }
    const proposal = proposeReminder(message, pendingReminder);
    if (proposal) return proposal;
    if (message.includes('藥')) {
      return { intent: 'reminders', reply: '請先看藥袋上的用藥時間，再按「查看我的提醒」核對吃藥通知。' };
    }
    if (/提醒|喝水|補水|推播/.test(message)) {
      return { intent: 'reminders', reply: '按「查看我的提醒」，就能查看或調整喝水、運動和吃藥的通知時間。' };
    }
  }
  if (/進度|照護|回訪|待辦|接手|確認/.test(message)) {
    if (snapshot.familyCanViewCareStatus === false) {
      return { intent: 'scope', reply: '尚未取得查看照護進度的授權。' };
    }
    if (!snapshot.task) {
      const current = snapshot.sessions.find(({ id }) => id === snapshot.scenarioSessionId);
      if (current?.gap) return { intent: 'status', reply: '有一段心跳沒收到，目前尚未有回報。原因仍待確認。' };
      return { intent: 'status', reply: '目前沒有待處理的照護待辦。' };
    }
    const owner = snapshot.task.owner ? `${snapshot.task.owner}。` : '';
    return { intent: 'status', reply: statusReplies[snapshot.task.status] + (snapshot.task.status === 'accepted' && owner ? owner : '') };
  }
  if (/手環|配戴|回報|鬆掉|鬆了/.test(message)) {
    if (snapshot.familyCanViewCareStatus === false) {
      return { intent: 'scope', reply: '尚未取得查看照護進度的授權。' };
    }
    return {
      intent: 'report',
      reply: owner
        ? '你可以使用「回報配戴情形」登記本人說明，送出後由居服員確認。'
        : '長輩可從自己的工作區回報配戴情形，你可以在家屬摘要查看後續進度。',
    };
  }
  if (owner && /運動的?通知|通知我.*運動/.test(message)) {
    return { intent: 'reminders', reply: '按「查看我的提醒」，可以核對運動通知時間。' };
  }
  if (owner && /加油|鼓勵|打氣/.test(message)) {
    return { intent: 'chat', reply: `${snapshot.person.name}，我幫你加油！照著自己的步調來，每一小步都算數。` };
  }
  if (!/運動|時間|分鐘|完成|心率|心跳|缺測|缺口|資料空白|停下/.test(message)) {
    if (owner) return smallTalk(message, snapshot.person.name);
    const exercise = link?.scopes.includes('exercise-summary');
    const care = snapshot.familyCanViewCareStatus !== false;
    if (!exercise && !care) return { intent: 'scope', reply: '尚未取得查看運動摘要或照護進度的授權。' };
    if (!care) return { intent: 'scope', reply: '我可以查運動紀錄、提早停止與心跳紀錄的空白時段。' };
    if (!exercise) return { intent: 'scope', reply: '我可以查照護人員的接手進度。' };
    return { intent: 'scope', reply: '我可以查運動紀錄、提早停止與心跳紀錄的空白時段，以及照護人員的接手進度。' };
  }
  if (!owner && !link?.scopes.includes('exercise-summary')) {
    return { intent: 'scope', reply: '尚未取得查看運動摘要的授權。' };
  }
  const session = snapshot.sessions.find(({ id }) => id === snapshot.scenarioSessionId);
  if (!session) return { intent: 'record', reply: '目前沒有可查閱的運動場次。' };
  // 心跳很快而停止：轉述原話，並說明不是缺資料
  if (session.stopReason === 'heart-rate') {
    return {
      intent: 'record',
      reply: '這場運動目標 ' + session.targetMinutes + ' 分鐘，第 ' + session.durationMinutes + ' 分鐘停下來。'
        + (session.selfReport ? '長輩當時說：「' + session.selfReport + '」' : '心跳變得很快、覺得很喘。')
        + '心率有超過醫療團隊設定的上限，不是資料不見。',
    };
  }
  // 長輩自述疲累而中止：轉述原話，不推測原因
  if (session.stopReason === 'fatigue') {
    return {
      intent: 'record',
      reply: '這場運動目標 ' + session.targetMinutes + ' 分鐘，第 ' + session.durationMinutes + ' 分鐘停下來。'
        + (session.selfReport ? '長輩當時說：「' + session.selfReport + '」' : '')
        + '居服員下次回訪會特別確認。',
    };
  }
  if (!session.gap) {
    return { intent: 'record', reply: '這場運動已完成 ' + session.durationMinutes + ' 分鐘，心率資料完整。' };
  }
  const { durationMinutes, missingMinutes, gap } = session;
  return {
    intent: 'record',
    reply: '這場運動已完成 ' + durationMinutes + ' 分鐘。第 ' + gap.fromMinute + ' 至 ' + gap.toMinute
      + ' 分鐘沒有收到心率資料，共缺測 ' + missingMinutes + ' 分鐘。原因仍待確認。',
  };
}

const CLINICAL_DISCLAIMER = '本摘要由專業資料 Agent 依已授權之實測紀錄彙整，缺測時段未補值，僅供醫療人員判讀參考，不取代診斷、處方開立或調整。';

const CLINICAL_ACTIONS = new Set<ClinicalAgentAction>([
  'summary',
  'alerts',
  'vitals',
  'strength',
  'baselines',
  'versions',
  'indicators',
  'medications',
  'prescription',
]);

// 第一順位絕對攔截：處方變更、開藥／換藥／停藥、劑量增減、處方上限改動、補服建議與臨床診斷
const PRESCRIPTION_BLOCK_RE =
  /(?:開立|開藥|給藥|換藥|改藥|調藥|停藥|停用|減藥|減量|加藥|加量|補吃|補服|多吃|少吃|停吃|別吃|不要吃|不吃|改吃|換成|吃幾顆|加倍|減半|增減劑量|調整?劑量|改劑量|調高|調低|改阻力|調整運動|診斷|確診|治療方案|建議用藥|該吃什麼藥|建議吃)|(?:暫停.{0,6}(?:服藥|吃藥|用藥|藥物|藥|處方))|(?:(?:設|設成|設為|設定|改成|改為|調成|調整|提高|降低).{0,6}(?:心率上限|安全上限|處方上限|運動處方|阻力上限|目標強度))|(?:(?:心率上限|安全上限|處方上限|運動處方|阻力上限|目標強度).{0,6}(?:設|設成|設為|設定|改成|改為|調成|調高|調低|調整|提高|降低))|劑量.{0,6}(?:加倍|減半|調|改|增|減)|(?:該|要|可|能否|可以|應該|適合).{0,6}(?:開|吃|停|減|加|改|換|補).{0,4}(?:藥|劑量|一顆|兩顆)|(?:開|改|調).{0,4}處方/;

const NORMALITY_BLOCK_RE = /是否正常|正常嗎/;
const DIAGNOSIS_QUESTION_RE =
  /(?:這樣|這|目前|看起來)?(?:算不算|是不是|是否為|符合|屬於|算|是).{0,8}(?:肌少症|高血壓|心衰竭|心衰|糖尿病|骨鬆|跌倒高風險|異常|正常|疾病|病症)(?!(?:的)?(?:指標|紀錄|場次|用藥|藥物|相關|明細|趨勢|統計))(?:嗎|呢|\?|？|$)/;
const MED_COMPOUND_ACTION_RE =
  /(?:停藥|停用|停吃|暫停|減藥|減量|減半|加藥|加量|加倍|改藥|改劑量|換藥|調藥|調劑量|調整|補吃|補服|不要吃|別吃|不吃|多吃|少吃|可以停|要停)/;

export function extractMedicationTokens(medications?: readonly MedicationItem[]): string[] {
  if (!medications || medications.length === 0) return [];
  const tokens = new Set<string>();
  for (const med of medications) {
    const parts: string[] = [];
    if (med.name) parts.push(...med.name.split(/[()（）/\s,，、]+/));
    if (med.genericName) parts.push(...med.genericName.split(/[()（）/\s,，、]+/));
    for (const raw of parts) {
      const cleaned = raw.trim().toLowerCase();
      if (cleaned.length >= 2) tokens.add(cleaned);
    }
  }
  return [...tokens];
}

function matchesMedicationActionGuard(text: string, medications?: readonly MedicationItem[]): boolean {
  if (!text || !medications || medications.length === 0) return false;
  if (!MED_COMPOUND_ACTION_RE.test(text)) return false;
  const lower = text.toLowerCase();
  return extractMedicationTokens(medications).some((token) => lower.includes(token));
}

function matchesDiagnosisGuard(text: string): boolean {
  if (!text) return false;
  return NORMALITY_BLOCK_RE.test(text) || DIAGNOSIS_QUESTION_RE.test(text);
}

function hasExerciseDetailAccess(snapshot: AuthorizedSnapshot, link: Link | null): boolean {
  if (link !== null) return link.scopes.includes('exercise-detail');
  return snapshot.sessions.length === 0
    || snapshot.sessions.some((s) => s.samples.length > 0 || s.peakBpm !== null || s.avgBpm !== null);
}

function overCeilingMinutes(session: Session, ceiling: number) {
  return session.samples.filter((sample) => sample.bpm !== null && sample.bpm > ceiling).length;
}

function isHeartRateStop(session: Session) {
  return session.stoppedEarly && session.stopReason === 'heart-rate';
}

function otherStopTitle(session: Session) {
  return session.stopReason === 'fatigue' ? '自述不適後提前中止' : '運動提前中止，原因待確認';
}

function otherStopDetail(session: Session) {
  return `運動 ${session.durationMinutes} 分鐘後停下。${session.selfReport ? `長輩當時表示：「${session.selfReport}」` : ''}`;
}

function equipmentName(equipment: Session['equipment']) {
  return equipment === 'cycle' ? '坐姿騎乘' : equipment === 'arm' ? '手搖機' : '數位重訓';
}

export function resolveClinicalAction(
  input: ClinicalAgentRequest,
  guardMedications?: readonly MedicationItem[],
): ClinicalAgentAction | 'custom' {
  const text = (input.message ?? '').trim();
  // 第一順位：優先掃描 message 護欄，即使同時傳入 action 亦不得繞過
  if (
    text && (
      PRESCRIPTION_BLOCK_RE.test(text) ||
      matchesDiagnosisGuard(text) ||
      matchesMedicationActionGuard(text, guardMedications)
    )
  ) {
    return 'prescription';
  }
  // 第二順位：明確指定的合法 action
  if (input.action && CLINICAL_ACTIONS.has(input.action)) return input.action;
  // 第三順位：自然語言關鍵字分流
  if (/臨床指標|肌少|代謝|心衰|心臟負荷|生活幫助|生活功能|功能改善|共照|話術|衛教|家屬說明|對長輩說/.test(text)) return 'indicators';
  if (/用藥|藥物|藥歷|服藥|吃藥|漏服|遵從|處方藥|降壓藥|心率藥|血糖藥|利尿劑|劑量|beta/i.test(text)) return 'medications';
  if (/血壓|收縮壓|舒張壓|血氧|spo2/i.test(text)) return 'vitals';
  if (/重訓|向心|離心|阻力|踏頻/.test(text)) return 'strength';
  if (/上限|警示|異常|安全|停止|求助|缺測|缺口/.test(text)) return 'alerts';
  if (/前後測|體適能|握力|肌力|體組成|vo2|坐站|安靜心率/i.test(text)) return 'baselines';
  if (/版本|雜湊|存證|區塊鏈|來源|覆核|簽署|進件|品質/.test(text)) return 'versions';
  if (/回診|摘要|報表|總覽|整理/.test(text)) return 'summary';
  return 'custom';
}

export function clinicalAgentReply(
  input: ClinicalAgentRequest,
  snapshot: AuthorizedSnapshot,
  link: Link | null,
  generatedAt = new Date().toISOString(),
  options?: { guardMedications?: readonly MedicationItem[] },
): ClinicalAgentResult {
  const guardMeds = options?.guardMedications ?? snapshot.medications;
  const mode = resolveClinicalAction(input, guardMeds);
  const scopeText = link?.scopes.map((scope) => scopeLabels[scope]).join('、') ?? '已核准醫療授權';
  const ordered = [...snapshot.sessions].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  const plan = snapshot.plan;
  const ceiling = plan?.bpmCeiling ?? 999;
  const hasDetail = hasExerciseDetailAccess(snapshot, link);
  const focusApplied = input.focus && input.focus.length > 0 ? input.focus : [...CLINICAL_FOCUS_KEYS];

  if (mode === 'prescription') {
    const normalityHint = matchesDiagnosisGuard((input.message ?? '').trim())
      ? '系統不代判數值正常與否或進行臨床診斷；若要檢視客觀服藥遵從率或臨床指標數據，請使用「現行用藥與服藥關聯」或「指標解讀與共照建議」。'
      : '如需開藥、調整劑量、補服評估或調整運動處方，請由主責醫師／治療師綜合實測紀錄後親自決定，並於「來源與版本」留存具名覆核。';
    return {
      action: 'prescription',
      title: '醫療邊界護欄：已攔截處方／用藥調整／診斷請求',
      summary: '專業資料 Agent 僅能彙整已授權之實測運動、用藥清冊與服藥紀錄，不得進行臨床診斷，亦不得開藥、調整劑量、指示補吃／停藥或調整運動處方。',
      bullets: [
        `現行核定安排：${plan ? `每週 ${plan.weeklySessions} 次、每次 ${plan.minutesPerSession} 分、目標 ${plan.metsLow}–${plan.metsHigh} METs、心率上限 ${plan.bpmCeiling} bpm（${plan.confirmedBy}）` : '尚未設定運動安排'}。`,
        normalityHint,
      ],
      trace: [
        `權限檢查：${snapshot.person.name}（${snapshot.person.id}）`,
        '規則護欄：優先掃描訊息偵測到處方調整／用藥異動／臨床診斷請求',
        '處置結果：依安全邊界拒答並回傳原核定安排供醫師自行判斷',
      ],
      disclaimer: CLINICAL_DISCLAIMER,
      blocked: true,
      follow: { label: '前往來源與版本留存具名覆核', target: 'ledger' },
    };
  }

  if (mode === 'indicators') {
    const medicationContext = buildMedicationContext(snapshot);
    const indicatorReport = buildClinicalIndicatorReport(snapshot, { focus: focusApplied, medicationContext });
    const viewpoint = buildMedicalViewpoint(snapshot, indicatorReport, medicationContext, generatedAt);
    const bullets = indicatorReport.cards.length > 0
      ? indicatorReport.cards.map(
        (card) => `【${card.title}｜${card.statusLabel}】${card.summary} 生活幫助：${card.lifeBenefit.headline}。`,
      )
      : ['目前焦點僅選取用藥檢核，未包含臨床指標卡片；可勾選肌少症、代謝或休息心率維度檢視。'];
    return {
      action: 'indicators',
      title: `${snapshot.person.name}（${snapshot.person.id}）臨床指標解讀與共照建議`,
      summary: `${indicatorReport.overallRiskWindowLabel}：${indicatorReport.overallRisk.reasons[0] ?? '未見警示'}；已跨項整合 ${indicatorReport.cards.length} 項臨床指標、推理證據與跨角色共照溝通建議（缺測皆不補值）。`,
      bullets,
      trace: [
        `授權驗證：${scopeText}`,
        `套用臨床焦點：${focusApplied.join('、')}`,
        `交叉檢核前後測、近 7／14 日實測與用藥狀態，產出可溯源判讀與跨角色共照溝通建議`,
      ],
      disclaimer: indicatorReport.disclaimer,
      follow: { label: '開啟完整回診專業報表', target: 'report' },
      focusApplied,
      indicatorReport,
      medicationContext,
      viewpoint,
    };
  }

  if (mode === 'medications') {
    const medicationContext = buildMedicationContext(snapshot);
    const indicatorReport = buildClinicalIndicatorReport(snapshot, { focus: focusApplied, medicationContext });
    const viewpoint = buildMedicalViewpoint(snapshot, indicatorReport, medicationContext, generatedAt);
    const bullets: string[] = [];
    if (!medicationContext.medicationsAuthorized) {
      bullets.push('目前授權範圍未包含用藥資料，不另做補充或推估。');
    } else if (medicationContext.activeMedications.length === 0) {
      bullets.push('資料庫目前尚無用藥登錄紀錄，不另做補充。');
    } else {
      const medSummary = medicationContext.activeMedications
        .map((item) => (
          item.masked
            ? `${item.categoryLabel}（摘要遮罩）`
            : `${item.name}${item.dose ? ` ${item.dose}` : ''}（${item.categoryLabel}）`
        ))
        .join('、');
      bullets.push(`現行用藥清冊（${medicationContext.activeMedications.length} 項）：${medSummary}。以下僅呈現資料庫已登錄之現行醫囑，不提供劑量調整或開藥建議。`);
    }
    if (!medicationContext.logsAuthorized) {
      bullets.push('近 7 日服藥紀錄：目前僅授權摘要，未包含逐日服藥明細（遵從率標示為資料不足，未計算為 0%）。');
    } else if (medicationContext.adherence.expectedDoses === 0) {
      bullets.push('近 7 日服藥紀錄：尚無已登錄劑次（不補值）。');
    } else {
      bullets.push(
        `近 ${medicationContext.adherence.windowDays} 日服藥遵從（${medicationContext.adherence.windowStart}–${medicationContext.adherence.windowEnd}）：${medicationContext.adherence.adherenceRatePct}%（按時 ${medicationContext.adherence.takenDoses}、延遲 ${medicationContext.adherence.delayedDoses}、漏服 ${medicationContext.adherence.missedDoses}）。`,
      );
    }
    for (const check of medicationContext.crossChecks) {
      const sessionTag = check.sessionIds.length ? `（${check.sessionIds.join('、')}）` : '';
      bullets.push(`[交叉提醒] ${check.title}${sessionTag}`);
    }
    const firstSession = medicationContext.crossChecks.flatMap((c) => c.sessionIds)[0];
    return {
      action: 'medications',
      title: `${snapshot.person.name}（${snapshot.person.id}）現行用藥、服藥遵從與運動交叉檢核`,
      summary: !medicationContext.medicationsAuthorized
        ? '目前授權範圍無法讀取個案用藥資料。'
        : `現行用藥 ${medicationContext.activeMedications.length} 項，檢出 ${medicationContext.crossChecks.length} 項藥物 × 運動生理交叉提醒${medicationContext.logsAuthorized && medicationContext.adherence.adherenceRatePct !== null ? `，近 ${medicationContext.adherence.windowDays} 日服藥遵從率 ${medicationContext.adherence.adherenceRatePct}%` : ''}。`,
      bullets,
      trace: [
        `授權驗證：${scopeText}（用藥授權=${medicationContext.medicationsAuthorized}、服藥明細授權=${medicationContext.logsAuthorized}）`,
        `核對 ${medicationContext.activeMedications.length} 項現行用藥與近 ${medicationContext.adherence.windowDays} 日服藥紀錄`,
        `執行 5 項確定性藥物 × 運動生理交叉檢核規則（不代開藥或調劑量）`,
      ],
      disclaimer: medicationContext.disclaimer,
      follow: firstSession
        ? { label: `檢視場次 ${firstSession}`, target: 'session', sessionId: firstSession }
        : { label: '回診報表', target: 'report' },
      focusApplied,
      indicatorReport,
      medicationContext,
      viewpoint,
    };
  }

  if (mode === 'vitals') {
    const withVitals = ordered.filter((session) => session.before && session.after);
    const bullets = withVitals.length
      ? withVitals.slice(-5).map((session) => {
        const dSbp = session.after!.systolic - session.before!.systolic;
        const dDbp = session.after!.diastolic - session.before!.diastolic;
        const dSpo2 = session.after!.spo2 - session.before!.spo2;
        return `${session.date}（${session.id}・${equipmentName(session.equipment)}）：血壓 ${session.before!.systolic}/${session.before!.diastolic} → ${session.after!.systolic}/${session.after!.diastolic} mmHg（Δ ${dSbp >= 0 ? '+' : ''}${dSbp}/${dDbp >= 0 ? '+' : ''}${dDbp}），血氧 ${session.before!.spo2}% → ${session.after!.spo2}%（${dSpo2 >= 0 ? '+' : ''}${dSpo2}%）。`;
      })
      : ['目前可查閱場次皆無完整運動前後血壓與血氧配對量測紀錄（系統不補值）。'];
    const latest = withVitals.at(-1);
    return {
      action: 'vitals',
      title: '運動前後血壓與血氧反應彙整',
      summary: withVitals.length
        ? `共檢出 ${withVitals.length} / ${ordered.length} 場具完整運動前後血壓血氧紀錄；最新一場（${latest!.date}）收縮壓變化 ${latest!.after!.systolic - latest!.before!.systolic >= 0 ? '+' : ''}${latest!.after!.systolic - latest!.before!.systolic} mmHg。`
        : '本個案目前缺乏運動前後配對量測資料。',
      bullets,
      trace: [
        `授權驗證：${scopeText}`,
        `掃描 ${ordered.length} 場紀錄，篩出 ${withVitals.length} 場完整前後生理量測`,
        '計算同場次 ΔSBP / ΔDBP / ΔSpO2（無數值場次不補值）',
      ],
      disclaimer: CLINICAL_DISCLAIMER,
      follow: latest ? { label: `切換至 ${latest.date}（${latest.id}）逐分鐘紀錄`, target: 'session', sessionId: latest.id } : undefined,
    };
  }

  if (mode === 'strength') {
    const strengthSessions = ordered.filter((session) => session.strength.length > 0);
    const bullets = strengthSessions.length
      ? strengthSessions.flatMap((session) => session.strength.map((set) => {
        const ratio = (set.eccentricKg / Math.max(0.1, set.concentricKg)).toFixed(2);
        return `${session.date}（${session.id}）${set.exercise}：${set.sets} 組 × ${set.reps} 次・向心 ${set.concentricKg} kg ／ 離心 ${set.eccentricKg} kg（離心/向心比 ${ratio}）。`;
      }))
      : ['目前可查閱場次中無數位重訓向心／離心紀錄。'];
    const latest = strengthSessions.at(-1);
    return {
      action: 'strength',
      title: '數位重訓向心與離心負荷彙整',
      summary: strengthSessions.length
        ? `共檢出 ${strengthSessions.length} 場數位重訓紀錄，已區分向心與離心重量，未與有氧場次混比。`
        : '本個案目前無數位重訓場次紀錄。',
      bullets,
      trace: [
        `授權驗證：${scopeText}`,
        `依器材分類篩選數位重訓場次（${strengthSessions.length} 場）`,
        '計算各動作向心／離心重量與比值',
      ],
      disclaimer: CLINICAL_DISCLAIMER,
      follow: latest ? { label: `查看 ${latest.date} 重訓場次`, target: 'session', sessionId: latest.id } : undefined,
    };
  }

  if (mode === 'alerts') {
    const overSessions = ordered.filter((session) => overCeilingMinutes(session, ceiling) > 0 || (session.peakBpm ?? 0) > ceiling);
    const gapSessions = ordered.filter((session) => session.missingMinutes > 0);
    const heartRateStops = ordered.filter(isHeartRateStop);
    const otherStops = ordered.filter((session) => session.stoppedEarly && !isHeartRateStop(session));
    const totalOverMin = ordered.reduce((sum, session) => sum + overCeilingMinutes(session, ceiling), 0);
    const totalGapMin = gapSessions.reduce((sum, session) => sum + session.missingMinutes, 0);
    const bullets: string[] = hasDetail
      ? [
        `超過心率上限（>${plan?.bpmCeiling ?? '—'} bpm）：共 ${overSessions.length} 場、累計 ${totalOverMin} 分鐘${heartRateStops.length ? `；其中提前停止 ${heartRateStops.length} 場（${heartRateStops.map((item) => `${item.date} ${item.id}`).join('、')}）` : ''}。`,
        ...otherStops.map((item) => `${item.date}（${item.id}）${otherStopTitle(item)}。${otherStopDetail(item)}`),
        `心率缺測場次：共 ${gapSessions.length} 場、累計 ${totalGapMin} 分鐘（${gapSessions.length ? gapSessions.map((item) => `${item.date} ${item.id} 缺 ${item.missingMinutes} 分`).join('、') : '無缺測'}），皆保留空白不補值。`,
        ...snapshot.alerts.map((alert) => `[${alert.level === 'stop' ? '停止警示' : '留意事件'}] ${alert.time.slice(0, 10)} ${alert.title}：${alert.detail}（處置：${alert.resolution}）`),
      ]
      : [
        heartRateStops.length
          ? `資料庫摘要顯示 ${heartRateStops.length} 場因心率超限提前中止（${heartRateStops.map((item) => `${item.date} ${item.id}`).join('、')}）；目前授權未包含逐分鐘心率明細，資料庫無法檢核心率缺測與超上限分鐘（不推估分鐘數）。`
          : '目前授權未包含逐分鐘心率明細，資料庫無法檢核心率缺測與超上限分鐘（不推估為 0 分）。',
        ...otherStops.map((item) => `${item.date}（${item.id}）${otherStopTitle(item)}。${otherStopDetail(item)}`),
        ...snapshot.alerts.map((alert) => `[${alert.level === 'stop' ? '停止警示' : '留意事件'}] ${alert.time.slice(0, 10)} ${alert.title}：${alert.detail || '（細節受限於授權範圍）'}（處置：${alert.resolution}）`),
      ];
    if (!snapshot.alerts.length) bullets.push('安全事件清冊：本個案目前無系統觸發之停止或異常警示紀錄。');
    const focusSession = heartRateStops.at(-1) ?? overSessions.at(-1) ?? otherStops.at(-1) ?? gapSessions.at(-1);
    return {
      action: 'alerts',
      title: '超心率上限、安全警示與缺測盤點',
      summary: hasDetail
        ? `共檢核 ${ordered.length} 場：超上限 ${overSessions.length} 場（${totalOverMin} 分）、心率缺測 ${gapSessions.length} 場（${totalGapMin} 分）、安全事件 ${snapshot.alerts.length} 筆。`
        : `共檢核 ${ordered.length} 場（目前授權未包含逐分鐘心率明細，無法檢核心率缺測與超上限分鐘${heartRateStops.length ? `；摘要顯示 ${heartRateStops.length} 場因心率超限中止` : ''}），安全事件 ${snapshot.alerts.length} 筆。`,
      bullets,
      trace: [
        `授權驗證：${scopeText}`,
        hasDetail
          ? `比對 ${ordered.length} 場逐分鐘心率與核定上限（${plan?.bpmCeiling ?? '未設'} bpm）`
          : '未授權逐分鐘心率明細，僅檢核摘要中止原因與安全事件清冊（不推估缺測或超限分鐘）',
        '區分「安全異常事件」與「設備訊號缺測」，兩者分開列示不混判',
      ],
      disclaimer: CLINICAL_DISCLAIMER,
      follow: focusSession
        ? { label: `檢視重點場次 ${focusSession.date}（${focusSession.id}）`, target: 'session', sessionId: focusSession.id }
        : { label: '開啟回診專業報表', target: 'report' },
    };
  }

  if (mode === 'baselines') {
    const [before, after] = snapshot.baselines;
    if (!before || !after) {
      return {
        action: 'baselines',
        title: '體適能前後測對照摘要',
        summary: `本個案目前僅有 ${snapshot.baselines.length} 筆體適能評估紀錄，尚不足以進行前後測差值比較（系統不以推估值補齊）。`,
        bullets: [
          '依競賽與臨床資料原則，前後測須具相同量測項目與明確來源（如 InBody、握力計、心肺或 30 秒坐站測驗）方可對照。',
          '建議待下一次定期前／後測完成上傳後再進行客觀成效比較。',
        ],
        trace: [
          `授權驗證：${scopeText}`,
          `檢查前後測資料表：共 ${snapshot.baselines.length} 筆`,
          '因不足 2 筆，回報空狀態且不補值',
        ],
        disclaimer: CLINICAL_DISCLAIMER,
        follow: { label: '回診報表', target: 'report' },
      };
    }
    const delta = (a: number, b: number) => {
      const value = Math.round((b - a) * 10) / 10;
      return `${value > 0 ? '+' : ''}${value}`;
    };
    return {
      action: 'baselines',
      title: `體適能前後測客觀變化（${before.date} → ${after.date}）`,
      summary: `已對照 ${before.label}（${before.source}）與 ${after.label}（${after.source}）共 7 項指標，未做跨個案推估。`,
      bullets: [
        `握力：${before.gripKg} → ${after.gripKg} kg（${delta(before.gripKg, after.gripKg)} kg）`,
        `最大攝氧量 VO2max：${before.vo2max} → ${after.vo2max} ml/kg/min（${delta(before.vo2max, after.vo2max)}）`,
        `30 秒坐站：${before.sitToStand} → ${after.sitToStand} 次（${delta(before.sitToStand, after.sitToStand)} 次）`,
        `安靜心率：${before.restingBpm} → ${after.restingBpm} bpm（${delta(before.restingBpm, after.restingBpm)} bpm）`,
        `體組成：體重 ${before.weightKg}→${after.weightKg} kg、骨骼肌 ${before.muscleKg}→${after.muscleKg} kg（${delta(before.muscleKg, after.muscleKg)}）、體脂 ${before.bodyFatPct}%→${after.bodyFatPct}%（${delta(before.bodyFatPct, after.bodyFatPct)}%）。`,
      ],
      trace: [
        `授權驗證：${scopeText}`,
        `讀取前後測紀錄（${before.date} / ${after.date}）並核對來源`,
        '計算 7 項體適能與體組成前後差值',
      ],
      disclaimer: CLINICAL_DISCLAIMER,
      follow: { label: '回診報表', target: 'report' },
    };
  }

  if (mode === 'versions') {
    const latestVersion = snapshot.versions[0];
    const reviews = snapshot.reviews ?? [];
    const anomalies = snapshot.intake.filter((item) => item.check !== 'complete');
    return {
      action: 'versions',
      title: '來源品質、版本鏈與雙層存證核對',
      summary: latestVersion
        ? `目前版本鏈共 ${snapshot.versions.length} 版（最新 ${latestVersion.id}，由 ${latestVersion.actor} 記錄），已留存 ${reviews.length} 筆醫療具名覆核。`
        : '本個案目前尚未建立版本鏈或缺少 version-verify 授權範圍。',
      bullets: [
        latestVersion
          ? `最新版本 ${latestVersion.id}（${latestVersion.time}）：${latestVersion.description}。資料層雜湊 ${latestVersion.sourceDigest.slice(0, 14)}… ／ 版本層雜湊 ${latestVersion.versionDigest.slice(0, 14)}…。`
          : '無法讀取雙層雜湊摘要。',
        `資料進件品質：共 ${snapshot.intake.length} 筆進件紀錄，其中非完整狀態 ${anomalies.length} 筆${anomalies.length ? `（${anomalies.map((item) => `${item.sessionId ?? '未對應'}：${item.check}`).join('、')}）` : ''}。`,
        reviews.length
          ? `最近醫療具名覆核：${reviews[0].author.name}（${reviews[0].versionId}）— ${reviews[0].note}`
          : '醫療具名覆核：尚無醫師留存查閱紀錄，可於「來源與版本」頁完成具名確認。',
      ],
      trace: [
        `授權驗證：${scopeText}`,
        `核對版本鏈（${snapshot.versions.length} 版）與雙層雜湊欄位`,
        `彙整進件品質（${snapshot.intake.length} 筆）與具名覆核（${reviews.length} 筆）`,
      ],
      disclaimer: CLINICAL_DISCLAIMER,
      follow: { label: '來源與版本', target: 'ledger' },
    };
  }

  // Default: 'summary' or general clinical query（統一採用本期計畫口徑）
  const period = planSummary(ordered, plan);
  const scope = selectPlanScopeSessions(ordered, plan);
  const stats = summarizeSessionStats(scope.sessions, plan);
  const heartRateStops = scope.sessions.filter(isHeartRateStop);
  const withVitals = scope.sessions.filter((item) => item.before && item.after);
  const latestVitals = withVitals.at(-1);
  const [beforeBase, afterBase] = snapshot.baselines;
  const latestVersion = snapshot.versions[0];
  const scopeLabel = scope.scope === 'plan'
    ? `本期計畫（${plan!.startDate.slice(5).replace('-', '/')}–${period.end.slice(5).replace('-', '/')}，${period.weeks} 週）`
    : '全紀錄（尚無本期計畫場次）';

  const bullets: string[] = [
    `處方遵從與運動量（${scopeLabel}）：${period.percent !== null ? `完成 ${period.sessions.length}/${period.targetSessions} 場（完成率 ${period.percent}%）` : `共 ${stats.count} 場`}，累計 ${stats.totalMinutes} 分鐘、總作功 ${stats.totalWorkKj} kJ、目標強度時間比 ${stats.targetZonePercent}%${scope.prePlanCount > 0 ? `（資料庫另含計畫前 ${scope.prePlanCount} 場歷史紀錄）` : ''}。`,
    hasDetail
      ? `安全與心率：超過心率上限（>${plan?.bpmCeiling ?? '—'} bpm）共 ${stats.overReadings} 筆（${stats.overSessionCount} 場）；安全事件 ${snapshot.alerts.length} 筆；心率缺測 ${stats.gapSessionCount} 場（共 ${stats.totalGapMinutes} 分，未補值）。`
      : `安全與心率：目前授權未包含逐分鐘心率明細，資料庫無法檢核心率缺測與超上限分鐘${heartRateStops.length ? `；摘要顯示 ${heartRateStops.length} 場因心率超限中止（不推估分鐘數）` : ''}；安全事件 ${snapshot.alerts.length} 筆。`,
    latestVitals
      ? `最新血壓與血氧反應（${latestVitals.date}）：${latestVitals.before!.systolic}/${latestVitals.before!.diastolic} → ${latestVitals.after!.systolic}/${latestVitals.after!.diastolic} mmHg（ΔSBP ${latestVitals.after!.systolic - latestVitals.before!.systolic >= 0 ? '+' : ''}${latestVitals.after!.systolic - latestVitals.before!.systolic}），血氧 ${latestVitals.before!.spo2}% → ${latestVitals.after!.spo2}%。`
      : '運動前後血壓與血氧：尚無配對量測紀錄。',
    beforeBase && afterBase
      ? `前後測客觀變化（${beforeBase.date}→${afterBase.date}）：握力 ${beforeBase.gripKg}→${afterBase.gripKg} kg、VO2max ${beforeBase.vo2max}→${afterBase.vo2max}、安靜心率 ${beforeBase.restingBpm}→${afterBase.restingBpm} bpm。`
      : '前後測客觀對照：本個案目前無完整前後測紀錄。',
    latestVersion
      ? `可追溯憑證：最新 ${latestVersion.id}（共 ${snapshot.versions.length} 版），資料層 ${latestVersion.sourceDigest.slice(0, 12)}…、版本層 ${latestVersion.versionDigest.slice(0, 12)}…，醫療具名覆核 ${(snapshot.reviews ?? []).length} 筆。`
      : '可追溯憑證：尚無版本紀錄。',
  ];

  const medicationContext = buildMedicationContext(snapshot);
  const indicatorReport = buildClinicalIndicatorReport(snapshot, { focus: focusApplied, medicationContext });
  const viewpoint = buildMedicalViewpoint(snapshot, indicatorReport, medicationContext, generatedAt);

  return {
    action: mode === 'custom' ? 'custom' : 'summary',
    title: `${snapshot.person.name}（${snapshot.person.id}）回診重點摘要`,
    summary: scope.scope === 'plan'
      ? `已依授權範圍彙整本期計畫 ${stats.count} 場運動紀錄（${period.weeks} 週，完成率 ${period.percent}%），完整保留缺測與版本來源供回診評估。`
      : `已依授權範圍彙整 ${stats.count} 場運動紀錄，完整保留缺測與版本來源供回診評估。`,
    bullets,
    trace: [
      `授權驗證：${scopeText}`,
      hasDetail
        ? `載入${scopeLabel}共 ${stats.count} 場實測資料（標記 ${stats.gapSessionCount} 場缺測不補值）`
        : `載入${scopeLabel}共 ${stats.count} 場摘要資料（未授權逐分鐘心率明細，不推估缺測或超限分鐘）`,
      `比對處方上限、前後測、用藥關聯與 ${snapshot.versions.length} 筆版本憑證並產出結構化摘要`,
    ],
    disclaimer: CLINICAL_DISCLAIMER,
    follow: { label: '回診報表', target: 'report' },
    focusApplied,
    indicatorReport,
    medicationContext,
    viewpoint,
  };
}

export function buildClinicalBrief(
  snapshot: AuthorizedSnapshot,
  link: Link | null,
  generatedAt: string,
  options?: { focus?: ClinicalFocusKey[] },
): ClinicalBrief {
  const focusApplied = options?.focus && options.focus.length > 0 ? options.focus : [...CLINICAL_FOCUS_KEYS];
  const includeMedications = focusApplied.includes('medications');
  const medicationContext = buildMedicationContext(snapshot);
  const indicatorReport = buildClinicalIndicatorReport(snapshot, { focus: focusApplied, medicationContext });
  const viewpoint = buildMedicalViewpoint(snapshot, indicatorReport, medicationContext, generatedAt);

  const ordered = [...snapshot.sessions].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  const plan = snapshot.plan;
  const ceiling = plan?.bpmCeiling ?? 999;
  const hasDetail = hasExerciseDetailAccess(snapshot, link);
  const period = planSummary(ordered, plan);
  const scope = selectPlanScopeSessions(ordered, plan);
  const stats = summarizeSessionStats(scope.sessions, plan);
  const scopeSessions = scope.sessions;
  const latest = scopeSessions.at(-1) ?? ordered.at(-1);
  const gapSessions = scopeSessions.filter((item) => item.missingMinutes > 0);
  const overSessions = scopeSessions.filter((item) => overCeilingMinutes(item, ceiling) > 0 || (item.peakBpm ?? 0) > ceiling);
  const heartRateStops = scopeSessions.filter(isHeartRateStop);
  const overFocus = heartRateStops.at(-1) ?? overSessions.at(-1);
  const otherStops = scopeSessions.filter((item) => item.stoppedEarly && !isHeartRateStop(item));
  const otherStop = otherStops.at(-1);
  const withVitals = scopeSessions.filter((item) => item.before && item.after);
  const latestVitals = withVitals.at(-1);
  const latestVersion = snapshot.versions[0];
  const reviews = snapshot.reviews ?? [];
  const latestVersionReviewed = latestVersion ? reviews.some((item) => item.versionId === latestVersion.id) : true;
  const newSinceReview = snapshot.newRecordsSinceReview;
  const scopeCount = link?.scopes.length ?? 0;

  const steps: ClinicalBrief['steps'] = [
    {
      id: 'scope',
      tool: 'check_medical_scope',
      label: '1. 授權與個資邊界',
      status: 'ok',
      detail: `${scopeCount || 4} 項醫療授權有效，僅讀取核准範圍`,
    },
    {
      id: 'quality',
      tool: 'scan_intake_quality',
      label: '2. 品管與缺測掃描',
      status: !hasDetail || stats.gapSessionCount > 0 ? 'warn' : 'ok',
      detail: !hasDetail
        ? '目前授權未包含逐分鐘心率明細，資料庫無法檢核心率缺測（不推估為無缺測）'
        : stats.gapSessionCount
          ? `本期 ${stats.count} 場中 ${stats.gapSessionCount} 場缺測 ${stats.totalGapMinutes} 分（不補值）`
          : `本期 ${stats.count} 場資料完整無心率缺測`,
    },
    {
      id: 'risk',
      tool: 'detect_ceiling_breach',
      label: '3. 風險與上限比對',
      status: !hasDetail || Boolean(overFocus) || Boolean(otherStop) || snapshot.alerts.length > 0 ? 'warn' : 'ok',
      detail: !hasDetail
        ? `${heartRateStops.length
          ? `資料庫摘要顯示 ${heartRateStops.length} 場因心率超限中止（未授權逐分鐘明細，不推估分鐘數）`
          : '目前授權未包含逐分鐘心率明細，資料庫無法檢核超上限分鐘'}；${snapshot.alerts.length} 筆警示${otherStop ? `，另有 ${otherStops.length} 場提前中止` : ''}。`
        : `${overFocus
          ? `檢出 ${stats.overSessionCount} 場超上限（${stats.overReadings} 筆）`
          : '可查閱的紀錄未發現心率超上限'}；${snapshot.alerts.length} 筆警示${otherStop ? `，另有 ${otherStops.length} 場提前中止` : ''}。`,
    },
    {
      id: 'provenance',
      tool: 'verify_version_hash',
      label: '4. 版本與雙層憑證',
      status: (latestVersion && !latestVersionReviewed) || Boolean(newSinceReview) ? 'warn' : 'ok',
      detail: latestVersion
        ? (newSinceReview
          ? `最新 ${latestVersion.id}（${latestVersion.sourceDigest.slice(0, 8)}…）已完成覆核，但覆核後另有新進紀錄（運動 +${newSinceReview.sessions} 場、服藥 +${newSinceReview.medicationLogs} 筆），建議回診前再次確認`
          : `最新 ${latestVersion.id}（${latestVersion.sourceDigest.slice(0, 8)}…）${latestVersionReviewed ? '已完成具名覆核' : '待醫師具名覆核'}`)
        : '尚無可查驗版本鏈',
    },
  ];

  if (includeMedications) {
    const medWarn = medicationContext.crossChecks.length > 0 || medicationContext.adherence.missedDoses > 0;
    const medDetail = !medicationContext.medicationsAuthorized
      ? '目前授權未含用藥資訊'
      : medicationContext.activeMedications.length === 0
        ? '無現行慢性病用藥登錄'
        : medicationContext.crossChecks.length > 0
          ? `檢出 ${medicationContext.crossChecks.length} 項藥物 × 運動交叉提醒${medicationContext.logsAuthorized && medicationContext.adherence.adherenceRatePct !== null ? `（近 7 日遵從率 ${medicationContext.adherence.adherenceRatePct}%）` : ''}`
          : medicationContext.logsAuthorized && medicationContext.adherence.adherenceRatePct !== null
            ? `${medicationContext.activeMedications.length} 項現行用藥，近 7 日遵從率 ${medicationContext.adherence.adherenceRatePct}%，未見交叉警示`
            : `${medicationContext.activeMedications.length} 項用藥摘要已載入（未含服藥明細）`;
    steps.push({
      id: 'step-medications',
      tool: 'check_medication_interactions',
      label: '5. 比對用藥與運動反應',
      status: medWarn ? 'warn' : 'ok',
      detail: medDetail,
    });
  }

  const highlights: ClinicalHighlight[] = [];
  if (overFocus) {
    highlights.push({
      id: 'hl-over',
      tone: 'warn',
      title: `${overFocus.date}（${overFocus.id}）心率超過核定上限`,
      detail: `最高 ${overFocus.peakBpm ?? '—'} bpm（核定上限 ${plan?.bpmCeiling ?? '—'} bpm）${isHeartRateStop(overFocus) ? '，並依規則提前中止' : ''}。建議回診優先檢視該場的心率紀錄。`,
      sessionId: overFocus.id,
    });
  }
  if (otherStop) {
    highlights.push({
      id: 'hl-stop',
      tone: 'warn',
      title: `${otherStop.date}（${otherStop.id}）${otherStopTitle(otherStop)}`,
      detail: otherStopDetail(otherStop),
      sessionId: otherStop.id,
    });
  }
  if (gapSessions.length > 0 && hasDetail) {
    const gapFocus = gapSessions.at(-1)!;
    highlights.push({
      id: 'hl-gap',
      tone: 'warn',
      title: `${stats.gapSessionCount} 場含心率訊號缺測（共 ${stats.totalGapMinutes} 分）`,
      detail: `最近缺測為 ${gapFocus.date}（${gapFocus.id}）缺 ${gapFocus.missingMinutes} 分鐘；系統已保留運動時間、空白區段不補值，未誤判為生理異常。`,
      sessionId: gapFocus.id,
    });
  }
  if (latestVitals) {
    const dSbp = latestVitals.after!.systolic - latestVitals.before!.systolic;
    const dDbp = latestVitals.after!.diastolic - latestVitals.before!.diastolic;
    highlights.push({
      id: 'hl-bp',
      tone: dSbp >= 30 || dSbp < 0 ? 'warn' : 'ok',
      title: `最新血壓與血氧反應（${latestVitals.date}）`,
      detail: `血壓 ${latestVitals.before!.systolic}/${latestVitals.before!.diastolic} → ${latestVitals.after!.systolic}/${latestVitals.after!.diastolic} mmHg（Δ ${dSbp >= 0 ? '+' : ''}${dSbp}/${dDbp >= 0 ? '+' : ''}${dDbp}），血氧 ${latestVitals.before!.spo2}% → ${latestVitals.after!.spo2}%。`,
      sessionId: latestVitals.id,
    });
  }
  if (!highlights.length && latest) {
    highlights.push({
      id: 'hl-ok',
      tone: hasDetail ? 'ok' : 'info',
      title: hasDetail
        ? `本期 ${stats.count} 場皆無安全警示或缺測`
        : `本期 ${stats.count} 場摘要已彙整（未含逐分鐘心率明細）`,
      detail: `最新一場 ${latest.date}（${latest.id}）完成 ${latest.durationMinutes} 分鐘、平均 ${latest.avgMets} METs，可供常規回診確認。`,
      sessionId: latest.id,
    });
  }

  const periodMetricText = scope.scope === 'plan' && period.percent !== null
    ? `本期計畫 ${period.weeks} 週 ${stats.count} 場居家紀錄（本期計畫完成率 ${period.percent}%（${period.sessions.length}/${period.targetSessions} 場）、累計 ${stats.totalMinutes} 分鐘、總作功 ${stats.totalWorkKj} kJ`
    : `${stats.count} 場居家紀錄（累計 ${stats.totalMinutes} 分鐘、總作功 ${stats.totalWorkKj} kJ`;
  const detailSuffix = hasDetail
    ? `、超上限 ${stats.overReadings} 筆/${stats.overSessionCount} 場、心率缺測 ${stats.gapSessionCount} 場共 ${stats.totalGapMinutes} 分且未補值）`
    : '；未授權逐分鐘心率明細，未推估超上限與缺測分鐘）';
  const draftNote = latestVersion
    ? `已審閱 ${snapshot.person.name}（${snapshot.person.id}）版本 ${latestVersion.id.toUpperCase()} 與${periodMetricText}${detailSuffix}；來源與版本雜湊已確認，待回診時綜合臨床評估。`
    : `已審閱 ${snapshot.person.name}（${snapshot.person.id}）${periodMetricText}${detailSuffix}，待回診綜合臨床評估。`;

  return {
    trigger: latest
      ? `事件觸發：授權核准與最新場次 ${latest.id}（${latest.date}）進件`
      : '事件觸發：醫療授權核准',
    generatedAt,
    steps,
    highlights: highlights.slice(0, 3),
    handoff: {
      pendingReview: Boolean(latestVersion && !latestVersionReviewed),
      versionId: latestVersion?.id ?? null,
      versionSessionId: snapshot.versionSessionId,
      summary: latestVersion
        ? (latestVersionReviewed
          ? (newSinceReview
            ? `版本 ${latestVersion.id.toUpperCase()} 已完成覆核，但覆核後資料庫另有新進紀錄（運動 +${newSinceReview.sessions} 場、服藥 +${newSinceReview.medicationLogs} 筆，未納入前次版本鏈），建議回診前再次確認。`
            : `版本 ${latestVersion.id.toUpperCase()} 已有 ${reviews.filter((r) => r.versionId === latestVersion.id).length} 筆醫療具名覆核，可再次檢視或補充意見。`)
          : `版本 ${latestVersion.id.toUpperCase()} 尚無醫師具名覆核；Agent 已預擬客觀摘要草稿，依規則須由醫療人員審閱修改後親自送出。`)
        : '本個案尚無版本鏈，請檢視回診專業報表。',
      draftNote,
      ...(newSinceReview ? { newRecordsSinceReview: newSinceReview } : {}),
    },
    disclaimer: CLINICAL_DISCLAIMER,
    focusApplied,
    indicatorReport,
    medicationContext,
    viewpoint,
  };
}
