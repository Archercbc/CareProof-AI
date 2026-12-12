import type { AuthorizedSnapshot } from './access.js';
import type {
  AgentViewpoint,
  ClinicalIndicatorReport,
  IndicatorStatus,
  MedicationAdherenceSummary,
  MedicationContext,
  MedicationCrossCheck,
  MedicationItem,
  MedicationLogEntry,
} from './clinical.js';
import type { Session } from './demo.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export const MEDICATION_DISCLAIMER =
  '本用藥模組僅供整理已登錄之現行醫囑清冊、服藥紀錄與運動生理對照提醒，不提供開藥、調整劑量、補服指示或停藥建議；任何用藥異動請由主治醫師評估。';

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function parseIsoDay(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** 以 UTC 日曆天安全加減 YYYY-MM-DD */
export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const dt = new Date(parseIsoDay(isoDate) + deltaDays * DAY_MS);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function diffCalendarDays(a: string, b: string): number {
  return Math.round((parseIsoDay(a) - parseIsoDay(b)) / DAY_MS);
}

function maxDate(dates: string[]): string | null {
  let latest: string | null = null;
  for (const date of dates) {
    if (latest === null || date > latest) latest = date;
  }
  return latest;
}

function sortSessionsDesc(sessions: Session[]): Session[] {
  return [...sessions].sort((a, b) => `${b.date}T${b.time}`.localeCompare(`${a.date}T${a.time}`));
}

function sortLogsDesc(logs: MedicationLogEntry[]): MedicationLogEntry[] {
  return [...logs].sort((a, b) =>
    `${b.date}T${b.scheduledTime}`.localeCompare(`${a.date}T${a.scheduledTime}`) || b.id.localeCompare(a.id),
  );
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function sessionLabel(session: Session): string {
  return `${session.id}（${session.date.slice(5).replace('-', '/')}）`;
}

function medicationDisplay(item: MedicationItem): string {
  return item.masked ? item.categoryLabel : item.dose ? `${item.name} ${item.dose}` : item.name;
}

export function buildMedicationContext(
  snapshot: AuthorizedSnapshot,
  options?: { windowDays?: number },
): MedicationContext {
  const windowDays = Math.max(1, Math.floor(options?.windowDays ?? 7));
  const medicationsAuthorized = snapshot.medications !== undefined;
  const logsAuthorized = snapshot.medicationLogs !== undefined;
  const activeMedications = (snapshot.medications ?? []).filter((item) => item.active);
  const allLogs = snapshot.medicationLogs ?? [];
  const medById = new Map((snapshot.medications ?? []).map((item) => [item.id, item]));

  const latestSessionDate = maxDate(snapshot.sessions.map((session) => session.date));
  const latestLogDate = logsAuthorized ? maxDate(allLogs.map((log) => log.date)) : null;

  // 服藥遵從 7 天日曆窗錨定於最新服藥紀錄日（無紀錄才退回最新場次日），避免補登未來場次沖掉既有服藥紀錄
  const windowEnd = logsAuthorized ? (latestLogDate ?? latestSessionDate) : null;
  const windowStart = windowEnd !== null ? shiftIsoDate(windowEnd, -(windowDays - 1)) : null;

  const recentLogs = logsAuthorized && windowStart !== null && windowEnd !== null
    ? sortLogsDesc(allLogs.filter((log) => log.date >= windowStart && log.date <= windowEnd))
    : [];

  let takenDoses = 0;
  let missedDoses = 0;
  let delayedDoses = 0;
  for (const log of recentLogs) {
    if (log.status === 'taken') takenDoses += 1;
    else if (log.status === 'missed') missedDoses += 1;
    else if (log.status === 'delayed') delayedDoses += 1;
  }

  const expectedDoses = takenDoses + missedDoses + delayedDoses;
  const adherenceRatePct = !logsAuthorized || expectedDoses === 0
    ? null
    : round1((100 * (takenDoses + delayedDoses)) / expectedDoses);

  let adherenceStatus: IndicatorStatus;
  if (!logsAuthorized || expectedDoses === 0) {
    adherenceStatus = 'insufficient_data';
  } else if (missedDoses > 0 || (adherenceRatePct !== null && adherenceRatePct < 85)) {
    adherenceStatus = 'attention';
  } else {
    adherenceStatus = 'stable';
  }

  const missedEvents = recentLogs
    .filter((log) => log.status === 'missed')
    .map((log) => ({
      logId: log.id,
      date: log.date,
      scheduledTime: log.scheduledTime,
      medicationId: log.medicationId,
      medicationName: medById.get(log.medicationId)?.name ?? log.medicationId,
      note: log.note,
    }));

  const adherence: MedicationAdherenceSummary = {
    windowDays,
    windowStart,
    windowEnd,
    expectedDoses,
    takenDoses,
    missedDoses,
    delayedDoses,
    adherenceRatePct,
    status: adherenceStatus,
    missedEvents,
  };

  // 交叉檢核採用近 14 日運動場次
  const recent14Start = latestSessionDate !== null ? shiftIsoDate(latestSessionDate, -13) : null;
  const recent14Sessions = recent14Start !== null
    ? sortSessionsDesc(snapshot.sessions.filter((session) => session.date >= recent14Start))
    : [];
  const plan = snapshot.plan;
  const crossChecks: MedicationCrossCheck[] = [];

  // 規則 1：BETA_BLOCKER_HR_RPE_MISMATCH
  const betaBlockers = activeMedications.filter((item) => item.exerciseFlags.includes('blunts_heart_rate'));
  if (betaBlockers.length > 0 && plan !== null) {
    const hits = recent14Sessions.filter(
      (session) => session.rpe >= 7 && session.peakBpm !== null && session.peakBpm <= plan.bpmCeiling,
    );
    if (hits.length > 0) {
      const top = hits[0];
      crossChecks.push({
        id: 'XC-BETA-HR-RPE',
        severity: 'warn',
        ruleCode: 'BETA_BLOCKER_HR_RPE_MISMATCH',
        title: '乙型阻斷劑可能鈍化心率，但自覺費力偏高',
        detail: `個案使用 ${betaBlockers.map(medicationDisplay).join('、')} 可能鈍化運動心率上升；場次 ${sessionLabel(top)} 最高心率 ${top.peakBpm} bpm 未超上限 ${plan.bpmCeiling} bpm，但自覺費力達 ${top.rpe} 分，建議併參 RPE 與血壓，勿僅以心率判讀強度。`,
        medicationIds: betaBlockers.map((item) => item.id),
        sessionIds: hits.map((session) => session.id),
        logIds: [],
        caregiverNote: '長輩有吃控制心跳的藥，就算心跳數字看起來不高，只要覺得很累或喘（RPE ≥ 7）就要立即放慢或休息。',
      });
    }
  }

  // 規則 2：ANTIHYPERTENSIVE_POST_BP_DROP
  const antihypertensives = activeMedications.filter((item) => item.exerciseFlags.includes('orthostatic_bp_drop'));
  if (antihypertensives.length > 0) {
    const hits = recent14Sessions.filter(
      (session) =>
        session.before !== null &&
        session.after !== null &&
        (session.after.systolic - session.before.systolic <= -10 || session.after.systolic < 100),
    );
    if (hits.length > 0) {
      const top = hits[0];
      crossChecks.push({
        id: 'XC-BP-DROP',
        severity: 'warn',
        ruleCode: 'ANTIHYPERTENSIVE_POST_BP_DROP',
        title: '降壓藥併見運動後收縮壓下降',
        detail: `個案使用 ${antihypertensives.map(medicationDisplay).join('、')}，且場次 ${sessionLabel(top)} 運動後收縮壓由 ${top.before!.systolic} 降至 ${top.after!.systolic} mmHg，請留意姿位性低血壓與服藥時間間隔。`,
        medicationIds: antihypertensives.map((item) => item.id),
        sessionIds: hits.map((session) => session.id),
        logIds: [],
        caregiverNote: '運動結束後請讓長輩先在椅子上靜坐 5 分鐘、補水並確認不頭暈再起身走動。',
      });
    }
  }

  // 規則 3：ANTIDIABETIC_FATIGUE_OR_HIGH_WORK
  const antidiabetics = activeMedications.filter((item) => item.exerciseFlags.includes('hypoglycemia_risk'));
  if (antidiabetics.length > 0) {
    const hits = recent14Sessions.filter(
      (session) => session.stopReason === 'fatigue' || session.workKj >= 50 || session.avgMets >= 3.5,
    );
    if (hits.length > 0) {
      const top = hits[0];
      const reasonText = top.stopReason === 'fatigue'
        ? `疲累提前中止${top.selfReport ? `（自述「${top.selfReport}」）` : ''}`
        : `作功 ${top.workKj} kJ／平均 ${top.avgMets} METs`;
      crossChecks.push({
        id: 'XC-DM-HYPO',
        severity: 'warn',
        ruleCode: 'ANTIDIABETIC_FATIGUE_OR_HIGH_WORK',
        title: '降血糖用藥併見疲累中止或較高運動消耗',
        detail: `個案使用 ${antidiabetics.map(medicationDisplay).join('、')}，場次 ${sessionLabel(top)} 出現${reasonText}，回診可確認運動前進食與血糖監測情形。`,
        medicationIds: antidiabetics.map((item) => item.id),
        sessionIds: hits.map((session) => session.id),
        logIds: [],
        caregiverNote: '運動前確認長輩是否已正常進食，手邊備妥含糖食物；若出現冒冷汗、發抖或異常疲累請立即停止並量測。',
      });
    }
  }

  // 規則 4：MISSED_DOSE_NEAR_ABNORMAL_SESSION（嚴格要求 logsAuthorized）
  if (logsAuthorized && missedEvents.length > 0) {
    const matchedLogIds: string[] = [];
    const matchedMedIds: string[] = [];
    const matchedSessions: Session[] = [];
    const pairs: string[] = [];

    for (const event of missedEvents) {
      const nearbyAbnormal = sortSessionsDesc(snapshot.sessions).filter(
        (session) =>
          Math.abs(diffCalendarDays(session.date, event.date)) <= 1 &&
          (session.stopReason === 'heart-rate' ||
            (session.peakBpm !== null && plan !== null && session.peakBpm > plan.bpmCeiling) ||
            session.rpe >= 7),
      );
      if (nearbyAbnormal.length > 0) {
        matchedLogIds.push(event.logId);
        matchedMedIds.push(event.medicationId);
        for (const session of nearbyAbnormal) {
          if (!matchedSessions.some((existing) => existing.id === session.id)) {
            matchedSessions.push(session);
          }
        }
        pairs.push(`${event.date} ${event.medicationName} 漏服與 ${sessionLabel(nearbyAbnormal[0])}`);
      }
    }

    if (matchedLogIds.length > 0) {
      crossChecks.push({
        id: 'XC-MISSED-ABNORMAL',
        severity: 'warn',
        ruleCode: 'MISSED_DOSE_NEAR_ABNORMAL_SESSION',
        title: '漏服紀錄與異常運動場次時序相近',
        detail: `紀錄顯示 ${pairs.join('；')} 之異常反應時序接近；整理供醫師回診一併評估服藥遵從與生理波動。`,
        medicationIds: uniqueStrings(matchedMedIds),
        sessionIds: matchedSessions.map((session) => session.id),
        logIds: uniqueStrings(matchedLogIds),
        caregiverNote: '本週有漏服紀錄，下次訪視時協助檢視藥盒與吃藥提醒是否需要微調時間。',
      });
    }
  }

  // 規則 5：DIURETIC_HR_DRIFT_OR_STOP（嚴格使用 != null 排除 undefined）
  const diuretics = activeMedications.filter((item) => item.exerciseFlags.includes('dehydration_drift'));
  if (diuretics.length > 0) {
    const hits = recent14Sessions.filter(
      (session) =>
        session.stopReason != null ||
        (session.peakBpm !== null && plan !== null && session.peakBpm > plan.bpmCeiling),
    );
    if (hits.length > 0) {
      const top = hits[0];
      crossChecks.push({
        id: 'XC-DIURETIC-DRIFT',
        severity: 'warn',
        ruleCode: 'DIURETIC_HR_DRIFT_OR_STOP',
        title: '利尿劑併見提前中止或心率偏高事件',
        detail: `個案使用 ${diuretics.map(medicationDisplay).join('、')}，且場次 ${sessionLabel(top)} 出現提前中止或心率偏高，建議回診評估體液平衡與運動補水節奏。`,
        medicationIds: diuretics.map((item) => item.id),
        sessionIds: hits.map((session) => session.id),
        logIds: [],
        caregiverNote: '提醒長輩運動前後依醫囑適量分次補水，留意是否口渴、頭暈或下肢抽筋。',
      });
    }
  }

  const caregiverReminders: string[] = crossChecks.map((check) => check.caregiverNote);
  if (activeMedications.some((item) => item.exerciseFlags.includes('fall_bleeding_caution'))) {
    caregiverReminders.push('個案有抗凝血／抗血小板藥物安全註記，運動與起身移動時請留意防跌與碰撞瘀青。');
  }
  if (activeMedications.some((item) => item.exerciseFlags.includes('dehydration_drift')) && !crossChecks.some((c) => c.ruleCode === 'DIURETIC_HR_DRIFT_OR_STOP')) {
    caregiverReminders.push('提醒長輩運動前後依醫囑適量分次補水，留意是否口渴、頭暈或下肢抽筋。');
  }
  if (adherence.missedDoses > 0 && !crossChecks.some((c) => c.ruleCode === 'MISSED_DOSE_NEAR_ABNORMAL_SESSION')) {
    caregiverReminders.push('本週有漏服紀錄，下次訪視時協助檢視藥盒與吃藥提醒是否需要微調時間。');
  }
  if (adherence.delayedDoses > 0) {
    caregiverReminders.push(`近 ${windowDays} 日有 ${adherence.delayedDoses} 次延遲服藥紀錄，訪視時可協助確認吃藥提醒時間是否合適。`);
  }

  return {
    caseId: snapshot.person.id,
    medicationsAuthorized,
    logsAuthorized,
    activeMedications,
    recentLogs,
    adherence,
    crossChecks,
    caregiverReminders: uniqueStrings(caregiverReminders),
    disclaimer: MEDICATION_DISCLAIMER,
  };
}

export function buildMedicalViewpoint(
  snapshot: AuthorizedSnapshot,
  indicators: ClinicalIndicatorReport,
  medications: MedicationContext,
  generatedAt: string,
): AgentViewpoint {
  const dateTag = indicators.evaluatedThrough ?? generatedAt.slice(0, 10);
  const attentionCards = indicators.cards.filter((card) => card.status === 'attention');
  const improvingCards = indicators.cards.filter((card) => card.status === 'improving');
  const hasWarnCross = medications.crossChecks.some((check) => check.severity === 'warn');

  let status: AgentViewpoint['status'] = 'ok';
  if (indicators.overallRisk.level === 'urgent') {
    status = 'urgent';
  } else if (
    indicators.overallRisk.level === 'watch' ||
    attentionCards.length > 0 ||
    hasWarnCross ||
    medications.adherence.missedDoses > 0
  ) {
    status = 'watch';
  }

  const headline = indicators.cards.length === 0
    ? '本次僅檢視用藥與服藥資料庫紀錄（未納入臨床指標維度）。'
    : status === 'urgent'
      ? `近 3 日出現高優先安全警示，回診需優先核對異常場次與用藥關聯（${attentionCards.length} 項指標待留意）。`
      : status === 'watch'
        ? `臨床趨勢整體可追蹤，但有 ${Math.max(attentionCards.length, medications.crossChecks.length, 1)} 項指標或用藥交叉提醒建議回診留意。`
        : improvingCards.length > 0
          ? `客觀臨床指標呈正向改善（${improvingCards.map((c) => c.title).join('、')}），近 3 日未見安全警示。`
          : '目前臨床指標與近 3 日運動安全表現平穩，持續依原排程追蹤。';

  const reasoning: string[] = [
    `${indicators.overallRiskWindowLabel}：${indicators.overallRisk.reasons[0] ?? '未見異常'}。`,
    ...indicators.cards.map((card) => `${card.title}（${card.statusLabel}）：${card.summary}`),
  ];

  if (medications.medicationsAuthorized) {
    if (medications.activeMedications.length === 0) {
      reasoning.push('現行醫囑清冊無長期慢性病用藥紀錄。');
    } else if (medications.logsAuthorized && medications.adherence.adherenceRatePct !== null) {
      reasoning.push(
        `近 ${medications.adherence.windowDays} 日服藥遵從率 ${medications.adherence.adherenceRatePct}%（按時 ${medications.adherence.takenDoses}、延遲 ${medications.adherence.delayedDoses}、漏服 ${medications.adherence.missedDoses}）。`,
      );
    } else if (!medications.logsAuthorized) {
      reasoning.push('目前僅授權用藥風險摘要，未含逐日服藥明細（未計算遵從率）。');
    }
    for (const check of medications.crossChecks) {
      reasoning.push(`用藥×運動檢核：${check.title}。`);
    }
  }

  const evidenceRefs = uniqueStrings([
    ...snapshot.alerts.map((alert) => alert.id),
    ...indicators.cards.flatMap((card) => card.relatedSessionIds),
    ...medications.crossChecks.flatMap((check) => [...check.medicationIds, ...check.sessionIds, ...check.logIds]),
    ...medications.adherence.missedEvents.map((event) => event.logId),
  ]);

  const careHandoff = medications.caregiverReminders[0]
    ?? indicators.cards.find((card) => card.status !== 'insufficient_data')?.lifeBenefit.caregiverWatchTip
    ?? '下次訪視持續協助核對穿戴與運動前後自覺狀態。';

  // 嚴守角色隔離：coach / family / elder 的交接話術不帶出具體處方商品名與劑量
  const coachHandoff = medications.crossChecks.some((c) => c.ruleCode === 'BETA_BLOCKER_HR_RPE_MISMATCH')
    ? '個案心率反應可能受慢性病用藥影響而偏平緩，訓練強度調整請併參 RPE 與自述感受，勿僅看心率數字。'
    : attentionCards.length > 0
      ? '近期有臨床指標或異常場次待醫療檢視，建議先維持保守阻力與強度，不主動加量。'
      : '近期指標穩定，可依既定計畫維持目前運動節奏與強度。';

  const elderHandoff = improvingCards[0]?.lifeBenefit.encouragementPrompt
    ?? indicators.cards[0]?.lifeBenefit.encouragementPrompt
    ?? '每一次規律完成運動都在幫身體累積體力，感覺累或喘時記得先休息。';

  const familyHandoff = improvingCards[0]?.lifeBenefit.headline
    ?? '長輩持續維持居家活動，回診時醫療團隊會一併檢視最新體能與安全紀錄。';

  const memoryTags = uniqueStrings([
    `risk:${indicators.overallRisk.level}`,
    ...indicators.cards.map((card) => `${card.key}:${card.status}`),
    ...medications.crossChecks.map((check) => `xcheck:${check.ruleCode}`),
    ...(medications.adherence.missedDoses > 0 ? ['medication:missed'] : []),
  ]);

  return {
    id: `VP-medical-${dateTag}`,
    agent: 'medical',
    generatedAt,
    focusKeys: indicators.activeFocus,
    status,
    headline,
    reasoning,
    evidenceRefs,
    handoffForAgents: {
      care: careHandoff,
      coach: coachHandoff,
      elder: elderHandoff,
      family: familyHandoff,
    },
    memoryTags,
  };
}
