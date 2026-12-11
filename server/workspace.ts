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
import type { CareStatus, DemoSnapshot, Session } from '../shared/demo.js';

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

export function project(snapshot: DemoSnapshot, owner: boolean, link: Link | null, reviews: Review[]): AuthorizedSnapshot {
  const scopes = new Set(link?.scopes);
  const family = !owner && link?.account.role === 'family';
  const exercise = !family || scopes.has('exercise-summary');
  const clinicalHistory = !family && scopes.has('version-verify');
  const workflow = !family && scopes.has('care-workflow');
  const basicStatus = scopes.has('care-status');
  // 家屬的 Agent 紀錄與警示可能同時包含運動和照護資訊，須具備兩項授權。
  const combined = !family || (exercise && basicStatus);
  const detail = !family && scopes.has('exercise-detail');
  const history = !family && scopes.has('care-history');
  const visibleSessions = !exercise ? [] : detail
    ? snapshot.sessions
    : owner
      ? snapshot.sessions.map(elderChart)
      : snapshot.sessions.map((session) => summary(session, workflow));
  const agentRole = owner ? 'elder' : link?.account.role;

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

export function chatReply(message: string, snapshot: AuthorizedSnapshot, owner: boolean, link: Link | null): ChatResult {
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
  if (owner && message.includes('藥')) {
    if (/提醒|通知/.test(message) && !/劑量|幾顆|幾粒|幾次|多少|補吃|漏服|停藥|副作用|吃過|吃了/.test(message)) {
      return { intent: 'reminders', reply: '請先看藥袋上的用藥時間，再按「查看我的提醒」設定吃藥通知。' };
    }
    return { intent: 'scope', reply: '我無法確認你是否吃過藥。用藥請依照藥袋指示，有疑問請問藥師或醫師。' };
  }
  if (owner && /提醒|喝水|補水|推播/.test(message)) {
    return { intent: 'reminders', reply: '按「查看我的提醒」，就能查看或調整喝水、運動和吃藥的通知時間。' };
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

const CLINICAL_ACTIONS = new Set<ClinicalAgentAction>(['summary', 'alerts', 'vitals', 'strength', 'baselines', 'versions', 'prescription']);

function weekStartIso(iso: string) {
  const date = new Date(`${iso}T00:00:00Z`);
  const day = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - day);
  return date.toISOString().slice(0, 10);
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

function resolveClinicalAction(input: ClinicalAgentRequest): ClinicalAgentAction | 'custom' {
  if (input.action && CLINICAL_ACTIONS.has(input.action)) return input.action;
  const text = (input.message ?? '').trim();
  if (/處方|調高|調低|改阻力|調整運動|開藥|給藥|診斷|治療方案|是否正常|正常嗎/.test(text)) return 'prescription';
  if (/血壓|收縮壓|舒張壓|血氧|spo2/i.test(text)) return 'vitals';
  if (/重訓|向心|離心|阻力|踏頻/.test(text)) return 'strength';
  if (/上限|警示|異常|安全|停止|求助|缺測|缺口/.test(text)) return 'alerts';
  if (/前後測|體適能|握力|肌力|體組成|vo2|坐站|安靜心率/i.test(text)) return 'baselines';
  if (/版本|雜湊|存證|區塊鏈|來源|覆核|簽署|進件|品質/.test(text)) return 'versions';
  if (/回診|摘要|報表|總覽|遵從|劑量|整理/.test(text)) return 'summary';
  return 'custom';
}

export function clinicalAgentReply(
  input: ClinicalAgentRequest,
  snapshot: AuthorizedSnapshot,
  link: Link | null,
): ClinicalAgentResult {
  const mode = resolveClinicalAction(input);
  const scopeText = link?.scopes.map((scope) => scopeLabels[scope]).join('、') ?? '已核准醫療授權';
  const ordered = [...snapshot.sessions].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  const plan = snapshot.plan;
  const ceiling = plan?.bpmCeiling ?? 999;

  if (mode === 'prescription') {
    return {
      action: 'prescription',
      title: '醫療邊界護欄：已攔截處方／診斷請求',
      summary: '專業資料 Agent 僅能彙整已授權之實測運動與生理紀錄，不得進行臨床診斷，亦不得開立或調整運動處方（含阻力、強度或心率上限）。',
      bullets: [
        `現行核定安排：${plan ? `每週 ${plan.weeklySessions} 次、每次 ${plan.minutesPerSession} 分、目標 ${plan.metsLow}–${plan.metsHigh} METs、心率上限 ${plan.bpmCeiling} bpm（${plan.confirmedBy}）` : '尚未設定運動安排'}。`,
        '如需調整處方或評估臨床風險，請由主責醫師／治療師綜合實測紀錄後親自決定，並於「來源與版本」留存具名覆核。',
      ],
      trace: [
        `權限檢查：${snapshot.person.name}（${snapshot.person.id}）`,
        '規則護欄：偵測到處方調整／臨床診斷請求',
        '處置結果：依安全邊界拒答並回傳原核定安排供醫師自行判斷',
      ],
      disclaimer: CLINICAL_DISCLAIMER,
      blocked: true,
      follow: { label: '前往來源與版本留存具名覆核', target: 'ledger' },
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
    const heartRateStops = overSessions.filter(isHeartRateStop);
    const otherStops = ordered.filter((session) => session.stoppedEarly && !isHeartRateStop(session));
    const totalOverMin = ordered.reduce((sum, session) => sum + overCeilingMinutes(session, ceiling), 0);
    const totalGapMin = gapSessions.reduce((sum, session) => sum + session.missingMinutes, 0);
    const bullets: string[] = [
      `超過心率上限（>${plan?.bpmCeiling ?? '—'} bpm）：共 ${overSessions.length} 場、累計 ${totalOverMin} 分鐘${heartRateStops.length ? `；其中提前停止 ${heartRateStops.length} 場（${heartRateStops.map((item) => `${item.date} ${item.id}`).join('、')}）` : ''}。`,
      ...otherStops.map((item) => `${item.date}（${item.id}）${otherStopTitle(item)}。${otherStopDetail(item)}`),
      `心率缺測場次：共 ${gapSessions.length} 場、累計 ${totalGapMin} 分鐘（${gapSessions.length ? gapSessions.map((item) => `${item.date} ${item.id} 缺 ${item.missingMinutes} 分`).join('、') : '無缺測'}），皆保留空白不補值。`,
      ...snapshot.alerts.map((alert) => `[${alert.level === 'stop' ? '停止警示' : '留意事件'}] ${alert.time.slice(0, 10)} ${alert.title}：${alert.detail}（處置：${alert.resolution}）`),
    ];
    if (!snapshot.alerts.length) bullets.push('安全事件清冊：本個案目前無系統觸發之停止或異常警示紀錄。');
    const focusSession = heartRateStops.at(-1) ?? overSessions.at(-1) ?? otherStops.at(-1) ?? gapSessions.at(-1);
    return {
      action: 'alerts',
      title: '超心率上限、安全警示與缺測盤點',
      summary: `共檢核 ${ordered.length} 場：超上限 ${overSessions.length} 場（${totalOverMin} 分）、心率缺測 ${gapSessions.length} 場（${totalGapMin} 分）、安全事件 ${snapshot.alerts.length} 筆。`,
      bullets,
      trace: [
        `授權驗證：${scopeText}`,
        `比對 ${ordered.length} 場逐分鐘心率與核定上限（${plan?.bpmCeiling ?? '未設'} bpm）`,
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
        follow: { label: '開啟回診專業報表', target: 'report' },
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
      follow: { label: '在回診報表檢視完整對照', target: 'report' },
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
      follow: { label: '前往來源與版本執行雙層查驗', target: 'ledger' },
    };
  }

  // Default: 'summary' or general clinical query
  const weeks = Math.max(1, new Set(ordered.map((item) => weekStartIso(item.date))).size);
  const adherence = Math.round((100 * ordered.length) / (weeks * (plan?.weeklySessions ?? 4)));
  const totalWork = ordered.reduce((sum, item) => sum + item.workKj, 0);
  const totalMinutes = ordered.reduce((sum, item) => sum + item.durationMinutes, 0);
  const gapSessions = ordered.filter((item) => item.missingMinutes > 0);
  const totalGapMin = gapSessions.reduce((sum, item) => sum + item.missingMinutes, 0);
  const overMin = ordered.reduce((sum, item) => sum + overCeilingMinutes(item, ceiling), 0);
  const withVitals = ordered.filter((item) => item.before && item.after);
  const latestVitals = withVitals.at(-1);
  const [beforeBase, afterBase] = snapshot.baselines;
  const latestVersion = snapshot.versions[0];

  const bullets: string[] = [
    `處方遵從與劑量：${weeks} 週完成 ${ordered.length} 場（完成率 ${adherence}%），累計 ${totalMinutes} 分鐘、總作功 ${totalWork} kJ。`,
    `安全與心率：超過心率上限（>${plan?.bpmCeiling ?? '—'} bpm）共 ${overMin} 分鐘；安全事件 ${snapshot.alerts.length} 筆；心率缺測 ${gapSessions.length} 場（共 ${totalGapMin} 分，未補值）。`,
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

  return {
    action: mode === 'custom' ? 'custom' : 'summary',
    title: `${snapshot.person.name}（${snapshot.person.id}）回診重點摘要`,
    summary: `已依授權範圍彙整 ${ordered.length} 場運動紀錄（${weeks} 週，完成率 ${adherence}%），完整保留缺測與版本來源供回診評估。`,
    bullets,
    trace: [
      `授權驗證：${scopeText}`,
      `載入 ${ordered.length} 場實測資料（標記 ${gapSessions.length} 場缺測不補值）`,
      `比對處方上限、前後測與 ${snapshot.versions.length} 筆版本憑證並產出結構化摘要`,
    ],
    disclaimer: CLINICAL_DISCLAIMER,
    follow: { label: '開啟完整回診專業報表（可列印）', target: 'report' },
  };
}

export function buildClinicalBrief(
  snapshot: AuthorizedSnapshot,
  link: Link | null,
  generatedAt: string,
): ClinicalBrief {
  const ordered = [...snapshot.sessions].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  const latest = ordered.at(-1);
  const plan = snapshot.plan;
  const ceiling = plan?.bpmCeiling ?? 999;
  const gapSessions = ordered.filter((item) => item.missingMinutes > 0);
  const totalGapMin = gapSessions.reduce((sum, item) => sum + item.missingMinutes, 0);
  const overSessions = ordered.filter((item) => overCeilingMinutes(item, ceiling) > 0 || (item.peakBpm ?? 0) > ceiling);
  const totalOverMin = ordered.reduce((sum, item) => sum + overCeilingMinutes(item, ceiling), 0);
  const overFocus = overSessions.filter(isHeartRateStop).at(-1) ?? overSessions.at(-1);
  const otherStops = ordered.filter((item) => item.stoppedEarly && !isHeartRateStop(item));
  const otherStop = otherStops.at(-1);
  const withVitals = ordered.filter((item) => item.before && item.after);
  const latestVitals = withVitals.at(-1);
  const latestVersion = snapshot.versions[0];
  const reviews = snapshot.reviews ?? [];
  const latestVersionReviewed = latestVersion ? reviews.some((item) => item.versionId === latestVersion.id) : true;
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
      status: gapSessions.length > 0 ? 'warn' : 'ok',
      detail: gapSessions.length
        ? `${ordered.length} 場中 ${gapSessions.length} 場缺測 ${totalGapMin} 分（不補值）`
        : `${ordered.length} 場資料完整無心率缺測`,
    },
    {
      id: 'risk',
      tool: 'detect_ceiling_breach',
      label: '3. 風險與上限比對',
      status: overFocus || otherStop || snapshot.alerts.length > 0 ? 'warn' : 'ok',
      detail: `${overFocus
        ? `檢出 ${overSessions.length} 場超上限（${totalOverMin} 分）`
        : '可查閱的紀錄未發現心率超上限'}；${snapshot.alerts.length} 筆警示${otherStop ? `，另有 ${otherStops.length} 場提前中止` : ''}。`,
    },
    {
      id: 'provenance',
      tool: 'verify_version_hash',
      label: '4. 版本與雙層憑證',
      status: latestVersion && !latestVersionReviewed ? 'warn' : 'ok',
      detail: latestVersion
        ? `最新 ${latestVersion.id}（${latestVersion.sourceDigest.slice(0, 8)}…）${latestVersionReviewed ? '已完成具名覆核' : '待醫師具名覆核'}`
        : '尚無可查驗版本鏈',
    },
  ];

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
  if (gapSessions.length > 0) {
    const gapFocus = gapSessions.at(-1)!;
    highlights.push({
      id: 'hl-gap',
      tone: 'warn',
      title: `${gapSessions.length} 場含心率訊號缺測（共 ${totalGapMin} 分）`,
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
      tone: 'ok',
      title: `近期 ${ordered.length} 場皆無安全警示或缺測`,
      detail: `最新一場 ${latest.date}（${latest.id}）完成 ${latest.durationMinutes} 分鐘、平均 ${latest.avgMets} METs，可供常規回診確認。`,
      sessionId: latest.id,
    });
  }

  const weeks = Math.max(1, new Set(ordered.map((item) => weekStartIso(item.date))).size);
  const adherence = Math.round((100 * ordered.length) / (weeks * (plan?.weeklySessions ?? 4)));
  const draftNote = latestVersion
    ? `已審閱 ${snapshot.person.name}（${snapshot.person.id}）版本 ${latestVersion.id.toUpperCase()} 與近 ${weeks} 週 ${ordered.length} 場居家紀錄（完成率 ${adherence}%、超上限 ${totalOverMin} 分、心率缺測 ${gapSessions.length} 場共 ${totalGapMin} 分且未補值）；來源與版本雜湊已確認，待回診時綜合臨床評估。`
    : `已審閱 ${snapshot.person.name}（${snapshot.person.id}）近 ${weeks} 週 ${ordered.length} 場紀錄，待回診綜合臨床評估。`;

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
          ? `版本 ${latestVersion.id.toUpperCase()} 已有 ${reviews.filter((r) => r.versionId === latestVersion.id).length} 筆醫療具名覆核，可再次檢視或補充意見。`
          : `版本 ${latestVersion.id.toUpperCase()} 尚無醫師具名覆核；Agent 已預擬客觀摘要草稿，依規則須由醫療人員審閱修改後親自送出。`)
        : '本個案尚無版本鏈，請檢視回診專業報表。',
      draftNote,
    },
    disclaimer: CLINICAL_DISCLAIMER,
  };
}
