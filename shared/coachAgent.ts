import type { AuthorizedSnapshot } from './access.js';
import type { Baseline, Equipment, ExercisePlan, Session } from './demo.js';
import { assessRisk, recentSessions, type RiskAssessment } from './risk.js';

// 模擬教練 Agent：以固定規則分析授權範圍內的運動紀錄，不呼叫外部 API，同樣輸入一定得到同樣輸出

export type FindingLevel = 'urgent' | 'watch' | 'info';
export type TrackingStatus = '追蹤中' | '達成' | '待確認';

export type WeeklyRow = {
  weekStart: string;
  sessions: number;
  minutes: number;
  targetSessions: number | null;
  targetMinutes: number | null;
  completionPct: number | null;
};

export type IntensityRow = {
  date: string;
  id: string;
  equipment: Equipment;
  avgMets: number;
  rpe: number;
  inPlanRange: boolean | null;
  stoppedEarly: boolean;
};

export type SameLoadRow = {
  id: string;
  date: string;
  minutes: number;
  avgWatts: number | null;
  avgBpm: number | null;
  // 每 1 W 需要的心跳數，越低代表同樣出力心臟負擔越小
  bpmPerWatt: number | null;
  // 心率有缺測時不拿來比較心率
  hrExcluded: boolean;
  stoppedEarly: boolean;
};

export type SameLoadComparison = {
  equipment: Equipment;
  resistance: number | null;
  rows: SameLoadRow[];
  first: SameLoadRow | null;
  latest: SameLoadRow | null;
  // 負值代表同樣功率下心率較低（效率變好）
  efficiencyChangePct: number | null;
};

export type BaselineDelta = {
  key: keyof Baseline;
  label: string;
  unit: string;
  before: number;
  after: number;
  delta: number;
  better: 'up' | 'down';
  improved: boolean;
};

// 疲累中止場次的逐分鐘分析
export type FatigueAnalysis = {
  sessionId: string;
  date: string;
  durationMinutes: number;
  targetMinutes: number;
  rpe: number;
  selfReport: string | null;
  // 暖身後穩定段與後段的分界：fadeAfter 之後功率開始下滑
  steadyFrom: number;
  fadeAfter: number;
  steadyWatts: number;
  lateWatts: number;
  wattsDropPct: number;
  steadyBpm: number | null;
  lateBpm: number | null;
  bpmDrift: number | null;
  peakBpm: number | null;
  minSpo2: number | null;
};

export type CoachFinding = { level: FindingLevel; title: string; detail: string; evidence: string[] };

export type CoachRecommendation = {
  title: string;
  detail: string;
  rationale: string;
  needsMedicalConfirm: boolean;
  // 建議內容使用的上限，一律取自醫療團隊確認的安排，不會超過
  limits: { metsHigh: number; bpmCeiling: number; minutes: number } | null;
};

export type TrackingItem = { item: string; metric: string; target: string; due: string; status: TrackingStatus; detail?: string };

type SessionOutcome = Pick<Session, 'id' | 'date' | 'durationMinutes' | 'targetMinutes' | 'stopReason' | 'selfReport' | 'peakBpm' | 'stoppedEarly'>;

export type CoachAgentReport = {
  agent: 'coach';
  generatedFor: string;
  input: {
    person: string;
    name: string;
    sessionsAnalysed: number;
    dateRange: { from: string; to: string } | null;
    devices: string[];
    baselines: number;
    alerts: number;
    plan: ExercisePlan | null;
  };
  events: { lastSession: SessionOutcome | null; recentStop: SessionOutcome | null; pendingHelp: boolean };
  risk: RiskAssessment;
  trends: {
    weekly: WeeklyRow[];
    intensity: IntensityRow[];
    sameLoad: SameLoadComparison | null;
    baseline: BaselineDelta[];
    fatigue: FatigueAnalysis[];
  };
  findings: CoachFinding[];
  recommendations: CoachRecommendation[];
  tracking: TrackingItem[];
  summary: string;
};

const equipmentLabels: Record<Equipment, string> = { cycle: '騎乘訓練台', arm: '手搖機', strength: '數位重訓' };
const levelRank: Record<FindingLevel, number> = { urgent: 0, watch: 1, info: 2 };

const round1 = (value: number) => Math.round(value * 10) / 10;
const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const present = <T>(values: (T | null)[]) => values.filter((value): value is T => value !== null);
const short = (date: string) => date.slice(5).replace('-', '/');
const tag = (session: Pick<Session, 'date' | 'id'>) => `${short(session.date)} ${session.id}`;
const order = (session: Session) => `${session.date}T${session.time}`;

function sessionOutcome(session: Session | undefined): SessionOutcome | null {
  if (!session) return null;
  const { id, date, durationMinutes, targetMinutes, stopReason, selfReport, peakBpm, stoppedEarly } = session;
  return { id, date, durationMinutes, targetMinutes, stopReason, selfReport, peakBpm, stoppedEarly };
}

const planLimits = (plan: ExercisePlan) => `每週 ${plan.weeklySessions} 次、每次 ${plan.minutesPerSession} 分鐘、${plan.metsLow}–${plan.metsHigh} METs，心率上限 ${plan.bpmCeiling} bpm`;
const missingPlan = '目前授權資料中尚無經醫療人員確認的運動安排';

function addDays(date: string, days: number) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

// 以星期一為一週起點，與教練趨勢頁一致
function mondayOf(date: string) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((day + 6) % 7));
}

// 場次阻力取第一筆有值的逐分鐘紀錄；摘要層沒有取樣時視為未知
const resistanceOf = (session: Session) => session.samples.find(({ resistance }) => resistance !== null)?.resistance ?? null;

function weeklyRows(sessions: Session[], plan: ExercisePlan | null): WeeklyRow[] {
  if (!sessions.length) return [];
  const targetSessions = plan?.weeklySessions ?? null;
  const targetMinutes = plan ? plan.weeklySessions * plan.minutesPerSession : null;
  const rows: WeeklyRow[] = [];
  const last = mondayOf(sessions.at(-1)!.date);
  // 連續列出每一週，沒有運動的週也保留為 0，避免趨勢看起來比實際好
  for (let start = mondayOf(sessions[0].date); start <= last; start = addDays(start, 7)) {
    const end = addDays(start, 6);
    const week = sessions.filter(({ date }) => date >= start && date <= end);
    rows.push({
      weekStart: start,
      sessions: week.length,
      minutes: week.reduce((sum, { durationMinutes }) => sum + durationMinutes, 0),
      targetSessions,
      targetMinutes,
      completionPct: targetSessions ? Math.min(100, Math.round(100 * week.length / targetSessions)) : null,
    });
  }
  return rows;
}

function intensityRows(sessions: Session[], plan: ExercisePlan | null): IntensityRow[] {
  return sessions.map((session) => ({
    date: session.date,
    id: session.id,
    equipment: session.equipment,
    avgMets: session.avgMets,
    rpe: session.rpe,
    inPlanRange: plan ? session.avgMets >= plan.metsLow && session.avgMets <= plan.metsHigh : null,
    stoppedEarly: session.stoppedEarly,
  }));
}

// 同器材（騎乘）同阻力的場次才放在一起比；阻力取場次數最多的那一段
function sameLoadComparison(sessions: Session[], timingExcluded: ReadonlySet<string>): SameLoadComparison | null {
  const cycles = sessions.filter((session) => session.equipment === 'cycle' && resistanceOf(session) !== null);
  if (!cycles.length) return null;
  const counts = new Map<number, number>();
  for (const session of cycles) counts.set(resistanceOf(session)!, (counts.get(resistanceOf(session)!) ?? 0) + 1);
  const resistance = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  const rows = cycles.filter((session) => resistanceOf(session) === resistance).map((session): SameLoadRow => {
    const hrExcluded = session.missingMinutes > 0 || session.avgBpm === null || timingExcluded.has(session.id);
    return {
      id: session.id,
      date: session.date,
      minutes: session.durationMinutes,
      avgWatts: session.avgWatts,
      avgBpm: hrExcluded ? null : session.avgBpm,
      bpmPerWatt: !hrExcluded && session.avgWatts ? Math.round(100 * session.avgBpm! / session.avgWatts) / 100 : null,
      hrExcluded,
      stoppedEarly: session.stoppedEarly,
    };
  });
  // 只拿完整完成、心率無缺測的場次比較效率，避免中止場次的後段拉低平均
  const comparable = rows.filter((row) => row.bpmPerWatt !== null && !row.stoppedEarly);
  const first = comparable[0] ?? null;
  const latest = comparable.length > 1 ? comparable.at(-1)! : null;
  const efficiencyChangePct = first && latest
    ? round1(100 * (latest.bpmPerWatt! - first.bpmPerWatt!) / first.bpmPerWatt!)
    : null;
  return { equipment: 'cycle', resistance, rows, first, latest, efficiencyChangePct };
}

const baselineFields: { key: keyof Baseline; label: string; unit: string; better: 'up' | 'down' }[] = [
  { key: 'gripKg', label: '握力', unit: 'kg', better: 'up' },
  { key: 'sitToStand', label: '30 秒坐站', unit: '次', better: 'up' },
  { key: 'vo2max', label: 'VO₂max', unit: 'ml/kg/min', better: 'up' },
  { key: 'muscleKg', label: '骨骼肌重', unit: 'kg', better: 'up' },
  { key: 'bodyFatPct', label: '體脂率', unit: '%', better: 'down' },
  { key: 'restingBpm', label: '安靜心率', unit: 'bpm', better: 'down' },
];

function baselineDeltas(baselines: Baseline[]): BaselineDelta[] {
  const sorted = [...baselines].sort((a, b) => a.date.localeCompare(b.date));
  const before = sorted[0];
  const after = sorted.at(-1);
  if (!before || !after || before === after) return [];
  return baselineFields.map(({ key, label, unit, better }) => {
    const from = before[key] as number;
    const to = after[key] as number;
    const delta = round1(to - from);
    return { key, label, unit, before: from, after: to, delta, better, improved: better === 'up' ? delta > 0 : delta < 0 };
  });
}

// 心率／功率比（每瓦心跳）高於暖身後前 3 分鐘基準 10% 的第一分鐘，視為疲勞開始；回傳該分鐘在陣列中的位置
function driftOnset(points: { bpm: number | null; watts: number }[]) {
  const ratios = points.map(({ bpm, watts }) => bpm !== null && watts > 0 ? bpm / watts : null);
  const base = mean(present(ratios.slice(0, 3)));
  if (base === null || ratios.slice(0, 3).includes(null)) return -1;
  return ratios.findIndex((ratio, index) => index >= 3 && ratio !== null && ratio > base * 1.1);
}

// 沒有心率時改找功率下滑的分界：取讓前後兩段各自最平穩（平方誤差最小）的切點
function fadePoint(watts: { minute: number; value: number }[]) {
  let best = { index: -1, error: Infinity };
  for (let index = 2; index <= watts.length - 2; index += 1) {
    const head = watts.slice(0, index).map(({ value }) => value);
    const tail = watts.slice(index).map(({ value }) => value);
    const headMean = mean(head)!;
    const tailMean = mean(tail)!;
    // 後段要比前段低才算疲勞下滑
    if (tailMean >= headMean) continue;
    const error = head.reduce((sum, value) => sum + (value - headMean) ** 2, 0)
      + tail.reduce((sum, value) => sum + (value - tailMean) ** 2, 0);
    if (error < best.error) best = { index, error };
  }
  return best.index;
}

const warmupMinutes = 3;

function fatigueAnalysis(session: Session): FatigueAnalysis | null {
  const working = session.samples.filter(({ minute, watts }) => minute >= warmupMinutes && watts !== null);
  if (working.length < 4) return null;
  const watts = working.map(({ minute, watts: value }) => ({ minute, value: value! }));
  const onset = driftOnset(working.map(({ bpm, watts: value }) => ({ bpm, watts: value! })));
  const index = onset > 0 ? onset : fadePoint(watts);
  if (index < 0) return null;
  const steady = working.slice(0, index);
  const late = working.slice(index);
  const steadyWatts = mean(steady.map(({ watts: value }) => value!))!;
  const lateWatts = mean(late.map(({ watts: value }) => value!))!;
  const steadyBpm = mean(present(steady.map(({ bpm }) => bpm)));
  const lateBpm = mean(present(late.map(({ bpm }) => bpm)));
  const spo2 = present(session.samples.map(({ spo2: value }) => value));
  return {
    sessionId: session.id,
    date: session.date,
    durationMinutes: session.durationMinutes,
    targetMinutes: session.targetMinutes,
    rpe: session.rpe,
    selfReport: session.selfReport ?? null,
    steadyFrom: steady[0].minute,
    fadeAfter: steady.at(-1)!.minute,
    steadyWatts: round1(steadyWatts),
    lateWatts: round1(lateWatts),
    wattsDropPct: Math.round(100 * (steadyWatts - lateWatts) / steadyWatts),
    steadyBpm: steadyBpm === null ? null : Math.round(steadyBpm),
    lateBpm: lateBpm === null ? null : Math.round(lateBpm),
    // 以四捨五入後的值相減，讓畫面上「前 → 後（+差）」三個數字一致
    bpmDrift: steadyBpm === null || lateBpm === null ? null : Math.round(lateBpm) - Math.round(steadyBpm),
    peakBpm: session.peakBpm,
    minSpo2: spo2.length ? Math.min(...spo2) : null,
  };
}

export function coachAgentReport(snapshot: AuthorizedSnapshot): CoachAgentReport {
  const { person, plan, baselines, alerts, intake } = snapshot;
  const sessions = [...snapshot.sessions].sort((a, b) => order(a).localeCompare(order(b)));
  const latest = sessions.at(-1);
  const today = latest?.date ?? '';
  const pendingHelp = snapshot.help?.status === 'notified';
  const assessed = assessRisk({ sessions, alerts, plan, pendingHelp });
  const risk = sessions.length || pendingHelp ? assessed : { ...assessed, reasons: ['目前授權範圍內沒有場次可判斷。'] };
  const recent = recentSessions(sessions);
  const recentIds = new Set(recent.map(({ id }) => id));
  const latestStop = recent.find(({ stoppedEarly }) => stoppedEarly);
  const weekly = weeklyRows(sessions, plan);
  const intensity = intensityRows(sessions, plan);
  const timingExcluded = new Set(intake.filter(({ check }) => check === 'time-mismatch').flatMap(({ sessionId }) => sessionId ? [sessionId] : []));
  const sameLoad = sameLoadComparison(sessions, timingExcluded);
  const baseline = baselineDeltas(baselines);
  const fatigueSessions = sessions.filter(({ stopReason }) => stopReason === 'fatigue');
  const fatigue = present(fatigueSessions.filter(({ id }) => !timingExcluded.has(id)).map(fatigueAnalysis));
  const ceiling = plan?.bpmCeiling ?? null;
  const findings: CoachFinding[] = [];

  // 1. 疲累中止：逐分鐘比較穩定段與後段
  for (const session of fatigueSessions) {
    const analysis = fatigue.find(({ sessionId }) => sessionId === session.id);
    const evidence = [
      `完成 ${session.durationMinutes}／${session.targetMinutes} 分鐘，阻力 ${resistanceOf(session) ?? '—'}`,
      `自覺費力 RPE ${session.rpe}`,
    ];
    if (session.selfReport) evidence.unshift(`長輩自述：「${session.selfReport}」`);
    if (analysis) {
      evidence.push(
        `功率：第 ${analysis.steadyFrom}–${analysis.fadeAfter} 分鐘平均 ${analysis.steadyWatts} W → 後段平均 ${analysis.lateWatts} W`,
      );
      if (analysis.bpmDrift !== null) {
        evidence.push(`心率：${analysis.steadyBpm} → ${analysis.lateBpm} bpm${analysis.peakBpm !== null ? `，最高 ${analysis.peakBpm} bpm` : ''}${ceiling !== null ? `，安排上限 ${ceiling} bpm` : ''}`);
      }
      if (analysis.minSpo2 !== null) evidence.push(`血氧最低 ${analysis.minSpo2}%`);
    }
    findings.push({
      level: 'watch',
      title: `${tag(session)} 疲累中止`,
      detail: analysis
        ? `依可用逐分鐘紀錄比較第 ${analysis.fadeAfter} 分鐘前後的功率與心率，供教練回看。`
        : '紀錄標示疲累中止，目前沒有足夠且適合比較的逐分鐘數值可分析後段變化。',
      evidence,
    });
  }

  // 2. 近 7 天自覺費力偏高
  const weekAgo = today ? addDays(today, -6) : '';
  const highRpe = sessions.filter(({ date, rpe }) => date >= weekAgo && rpe >= 7);
  if (highRpe.length >= 2) {
    findings.push({
      level: 'watch',
      title: `近 7 天自覺費力 ≥ 7 共 ${highRpe.length} 次`,
      detail: `以最新場次往前計算 7 天，共有 ${highRpe.length} 場自評費力達 7 分以上，供教練對照當時的器材與狀況。`,
      evidence: highRpe.map((session) => `${tag(session)} ${equipmentLabels[session.equipment]} RPE ${session.rpe}，平均 ${session.avgMets} METs`),
    });
  }

  // 3. 心率超過上限的場次：最近 3 天內為緊急，較早的列為已處理的背景資訊
  for (const session of sessions.filter((item) => item.stopReason === 'heart-rate' || (ceiling !== null && (item.peakBpm ?? 0) > ceiling))) {
    const alert = alerts.find(({ sessionId }) => sessionId === session.id);
    const recent = recentIds.has(session.id);
    findings.push({
      level: recent ? 'urgent' : 'info',
      title: `${tag(session)} 心率上限事件${recent ? '' : '（較早紀錄）'}`,
      detail: recent
        ? '此場次落在最近 3 天的紀錄區間，請將心率紀錄與事件交由相關人員確認。'
        : '保留此事件供追蹤，處理情況以提醒與回訪紀錄為準。',
      evidence: [
        `最高心率 ${session.peakBpm ?? '—'} bpm${ceiling ? `，上限 ${ceiling}` : ''}`,
        `完成 ${session.durationMinutes}／${session.targetMinutes} 分鐘`,
        ...(alert ? [`${alert.id}：${alert.resolution || alert.title}`] : []),
      ],
    });
  }

  // 4. 疲累中止後的下一場
  const lastFatigue = fatigueSessions.at(-1);
  const after = lastFatigue ? sessions.filter((session) => order(session) > order(lastFatigue)) : [];
  if (lastFatigue && after.length) {
    const next = after[0];
    findings.push({
      level: 'info',
      title: `${tag(next)} 疲累中止後下一場${next.durationMinutes >= next.targetMinutes ? '已完成' : '仍未完成'}`,
      detail: `${equipmentLabels[next.equipment]}完成 ${next.durationMinutes}／${next.targetMinutes} 分鐘，RPE ${next.rpe}。可對照後續紀錄確認變化。`,
      evidence: [`平均 ${next.avgWatts ?? '—'} W、${next.avgMets} METs`, `平均心率 ${next.avgBpm ?? '—'}、最高 ${next.peakBpm ?? '—'} bpm`],
    });
  }

  // 5. 同阻力心率效率（正向）
  if (sameLoad?.first && sameLoad.latest && sameLoad.efficiencyChangePct !== null) {
    const change = sameLoad.efficiencyChangePct;
    // 變化在 ±3% 內視為持平，避免把取樣擺動當成趨勢
    const trend = change <= -3 ? 'better' : change >= 3 ? 'worse' : 'flat';
    const stopped = sameLoad.rows.filter((row) => row.stoppedEarly && row.bpmPerWatt !== null);
    const excluded = sameLoad.rows.filter(({ hrExcluded }) => hrExcluded);
    findings.push({
      level: trend === 'worse' ? 'watch' : 'info',
      title: trend === 'flat'
        ? `同阻力 ${sameLoad.resistance} 騎乘：心率效率穩定（${sameLoad.latest.bpmPerWatt} bpm/W）`
        : `同阻力 ${sameLoad.resistance} 騎乘：每瓦心跳${trend === 'better' ? '下降' : '上升'} ${Math.abs(change)}%`,
      detail: '比較相同阻力下首場與最近一場有可用心率與功率、且完整完成的場次。',
      evidence: [
        `${tag(sameLoad.first)}：${sameLoad.first.avgWatts} W／${sameLoad.first.avgBpm} bpm（${sameLoad.first.bpmPerWatt} bpm/W）`,
        `${tag(sameLoad.latest)}：${sameLoad.latest.avgWatts} W／${sameLoad.latest.avgBpm} bpm（${sameLoad.latest.bpmPerWatt} bpm/W）`,
        ...stopped.map((row) => `${tag(row)} 中止場次 ${row.bpmPerWatt} bpm/W，未納入首末場比較`),
        ...excluded.map((row) => `${tag(row)} 心率資料未納入比較`),
      ],
    });
  }

  // 6. 前後測進步（正向）
  const improved = baseline.filter(({ improved: up }) => up);
  if (improved.length) {
    findings.push({
      level: 'info',
      title: `前後測 ${improved.length}／${baseline.length} 項進步`,
      detail: '以下列出首次與最近一次量測中朝預期方向變化的項目。',
      evidence: improved.map(({ label, before, after: to, delta, unit }) => `${label} ${before} → ${to}（${delta > 0 ? '+' : ''}${delta} ${unit}）`),
    });
  }

  // 7. 每週頻率與強度落點
  const thisWeek = weekly.at(-1);
  const inRange = intensity.filter(({ inPlanRange }) => inPlanRange).length;
  if (thisWeek) {
    const minutesPct = thisWeek.targetMinutes ? Math.round(100 * thisWeek.minutes / thisWeek.targetMinutes) : null;
    findings.push({
      level: minutesPct !== null && minutesPct < 80 ? 'watch' : 'info',
      title: `${short(thisWeek.weekStart)} 當週記錄 ${thisWeek.sessions} 次、${thisWeek.minutes} 分鐘`,
      detail: plan
        ? `當週次數達成 ${thisWeek.completionPct ?? '—'}%，分鐘達成 ${minutesPct ?? '—'}%。全部 ${intensity.length} 場中有 ${inRange} 場平均強度落在 ${plan.metsLow}–${plan.metsHigh} METs。`
        : `${missingPlan}，只能比較各週記錄的場次與分鐘數。`,
      evidence: weekly.map((row) => `${short(row.weekStart)} 週：${row.sessions} 次、${row.minutes}${row.targetMinutes !== null ? `／${row.targetMinutes}` : ''} 分`),
    });
  }

  // 8. 資料品質：缺測與時鐘不一致的場次不做心率比較
  const quality = [
    ...sessions.filter(({ missingMinutes, gap }) => missingMinutes > 0 && gap).map((session) => `${tag(session)} 第 ${session.gap!.fromMinute}–${session.gap!.toMinute} 分鐘心率缺測`),
    ...intake.filter(({ check, sessionId }) => check === 'time-mismatch' && sessionId).map(({ sessionId, handling }) => `${sessionId} ${handling}`),
  ];
  if (quality.length) {
    findings.push({
      level: 'info',
      title: `${quality.length} 場資料不完整，已排除於心率比較`,
      detail: '缺測或時鐘不一致的場次保留功率等其他數值，但不拿心率做趨勢判斷。',
      evidence: quality,
    });
  }

  const limits = plan ? { metsHigh: plan.metsHigh, bpmCeiling: plan.bpmCeiling, minutes: plan.minutesPerSession } : null;
  const recommendations: CoachRecommendation[] = [];
  const recommend = (title: string, detail: string, rationale: string, needsMedicalConfirm = false) => {
    recommendations.push({ title, detail, rationale, needsMedicalConfirm: needsMedicalConfirm || !plan, limits });
  };

  // 同一追蹤期固定從原場次起算，新紀錄不重設期限。
  const reference = fatigueSessions.find(({ id }) => id === snapshot.versionSessionId) ?? fatigueSessions[0];
  const due7 = reference ? addDays(reference.date, 7) : '';
  const followUps = reference ? sessions.filter((session) => order(session) > order(reference) && session.date <= due7) : [];
  const firstFollowUp = followUps[0];
  const repeatFatigue = followUps.filter(({ stopReason }) => stopReason === 'fatigue');

  if (pendingHelp) {
    recommend('先確認待處理的求助', '查看目前求助狀態，確認由指定人員接手。', '長輩已發出求助，尚未有人接手。');
  }
  if (risk.level === 'urgent' && (!pendingHelp || risk.reasons.length > 1)) {
    recommend('交由醫療人員確認近期安全事件', '提供場次、已記錄的數值與處理情形，請醫療人員確認後續安排。', risk.reasons.filter((reason) => !reason.includes('發出求助')).join('。'), true);
  }
  if (reference && repeatFatigue.length) {
    recommend('回看重複發生的疲累中止', '整理原場次與後續中止紀錄，請醫療人員確認後續安排。', `${tag(reference)} 後 7 天內記錄 ${repeatFatigue.length} 次疲累中止。`, true);
  } else if (lastFatigue && recentIds.has(lastFatigue.id)) {
    recommend('確認近期疲累中止的紀錄', '核對當時的自述、已記錄的量測與回訪情況，並追蹤後續場次。', `${tag(lastFatigue)} 記為疲累中止。`);
  }
  if (highRpe.length) {
    recommend('回看自覺費力偏高的場次', '對照場次、器材及自述，並記錄後續觀察。', `近 7 天 RPE 達 7 分以上共 ${highRpe.length} 次（${highRpe.map(tag).join('、')}）。`);
  }
  if (!plan) {
    recommend('確認是否已有運動安排', `${missingPlan}。請先確認安排，再比對頻率、時長及強度。`, '目前只有已記錄的數值可供回看。', true);
  } else if (risk.level === 'urgent') {
    recommend('查閱已確認的運動安排', `現有安排為${planLimits(plan)}。後續調整請由醫療人員確認。`, '近期有待確認的安全事件或求助。', true);
  } else {
    recommend('依已確認的運動安排比對', `現有安排為${planLimits(plan)}。如需調整負荷，請交由醫療人員確認。`, plan.confirmedBy ? `安排確認者為${plan.confirmedBy}。` : '採用個案目前的運動安排。');
  }

  const latestBaseline = [...baselines].sort((a, b) => a.date.localeCompare(b.date)).at(-1);
  const tracking: TrackingItem[] = [];
  if (reference) {
    tracking.push({
      item: '疲累中止是否再發生',
      metric: '原場次後 7 天內的疲累中止紀錄',
      target: '0 次',
      due: due7,
      status: repeatFatigue.length ? '待確認' : today >= due7 ? '達成' : '追蹤中',
      detail: `原場次 ${tag(reference)}。${repeatFatigue.length ? `期間再次中止：${repeatFatigue.map(tag).join('、')}。` : '期間尚無再次中止的紀錄。'}`,
    });
    tracking.push({
      item: '疲累中止後完成度',
      metric: '原場次後第一場的完成分鐘',
      target: '達到該場紀錄的目標分鐘',
      due: due7,
      status: firstFollowUp && firstFollowUp.durationMinutes >= firstFollowUp.targetMinutes ? '達成' : '追蹤中',
      detail: firstFollowUp ? `${tag(firstFollowUp)} 完成 ${firstFollowUp.durationMinutes}／${firstFollowUp.targetMinutes} 分鐘。` : undefined,
    });
  }
  if (thisWeek?.targetSessions) {
    tracking.push({
      item: '每週運動頻率',
      metric: '最新一週紀錄次數',
      target: `${thisWeek.targetSessions} 次／週`,
      due: addDays(thisWeek.weekStart, 6),
      status: thisWeek.sessions >= thisWeek.targetSessions ? '達成' : '追蹤中',
    });
  }
  if (sameLoad?.latest) {
    tracking.push({
      item: `同阻力 ${sameLoad.resistance} 心率效率`,
      metric: 'bpm/W（完整場次）',
      target: `不高於 ${sameLoad.latest.bpmPerWatt}`,
      due: addDays(today, 14),
      status: '追蹤中',
    });
  }
  if (latestBaseline) {
    tracking.push({
      item: '下次前後測',
      metric: '握力、30 秒坐站、VO₂max',
      target: '維持或進步',
      due: addDays(latestBaseline.date, 28),
      status: '追蹤中',
    });
  }

  const summary = sessions.length
    ? `最新場次 ${tag(latest!)}，記錄 ${latest!.durationMinutes}／${latest!.targetMinutes} 分鐘${latest!.stoppedEarly ? '，有提早停止的紀錄' : ''}。`
    : '目前授權範圍內沒有運動紀錄可分析。';

  return {
    agent: 'coach',
    generatedFor: person.id,
    input: {
      person: `${person.name}（${person.id}）`,
      name: person.name,
      sessionsAnalysed: sessions.length,
      dateRange: sessions.length ? { from: sessions[0].date, to: today } : null,
      devices: [...new Set(sessions.map(({ source }) => source).filter(Boolean))],
      baselines: baselines.length,
      alerts: alerts.length,
      plan,
    },
    events: { lastSession: sessionOutcome(latest), recentStop: sessionOutcome(latestStop), pendingHelp },
    risk,
    trends: { weekly, intensity, sameLoad, baseline, fatigue },
    findings: findings.sort((a, b) => levelRank[a.level] - levelRank[b.level]),
    recommendations,
    tracking,
    summary,
  };
}

export const coachQuestions = [
  '這次為什麼停？下次怎麼排？',
  '本週可以加重嗎？',
  '要不要請醫療人員看？',
  '最近要追蹤什麼？',
] as const;

function describeStop(session: SessionOutcome, plan: ExercisePlan | null) {
  const reason = session.stopReason === 'heart-rate'
    ? '紀錄顯示觸發心率上限'
    : session.stopReason === 'fatigue' ? '紀錄標示疲累中止' : '紀錄未填寫中止原因';
  const measurement = session.stopReason === 'heart-rate' && session.peakBpm !== null
    ? `，最高心率 ${session.peakBpm} bpm${plan ? `（目前安排上限 ${plan.bpmCeiling} bpm）` : ''}`
    : '';
  return `${tag(session)} 做了 ${session.durationMinutes} 分鐘後提早停止，${reason}${measurement}。${session.selfReport ? `當時自述「${session.selfReport}」。` : ''}`;
}

export function coachReply(message: string, report: CoachAgentReport): string {
  const { input: { name, plan }, events: { lastSession, recentStop, pendingHelp }, recommendations, risk, tracking, trends } = report;
  const start = `${name}｜`;
  const planText = plan ? `目前確認的安排為${planLimits(plan)}。` : `${missingPlan}。`;
  const next = recommendations[0]?.detail;

  if (/醫療|醫師|醫生/.test(message)) {
    if (pendingHelp) return `${start}已發出求助，尚未有指定人員接手。請先查看求助處理狀態。`;
    const medical = recommendations.find(({ needsMedicalConfirm }) => needsMedicalConfirm);
    return `${start}${medical ? `${medical.rationale}${medical.detail}` : '最近紀錄未出現需轉交的安全提醒。若要調整運動安排，可請醫療人員確認。'}`;
  }

  if (/停|為什麼|怎麼排|下次/.test(message)) {
    if (pendingHelp) return `${start}${next}`;
    if (!lastSession) return `${start}目前授權範圍沒有運動紀錄，無法判斷中止原因。${planText}`;
    const event = recentStop ?? (lastSession.stoppedEarly ? lastSession : null);
    if (event) return `${start}${describeStop(event, plan)}${next ?? planText}`;
    return `${start}最近紀錄沒有提早中止。${tag(lastSession)} 完成 ${lastSession.durationMinutes}／${lastSession.targetMinutes} 分鐘。${planText}`;
  }

  if (/加重|阻力|強度|安排|負荷/.test(message)) {
    if (pendingHelp) return `${start}${next}${planText}`;
    if (!plan) return `${start}${planText}請先由醫療人員確認，才能比對運動負荷。`;
    const context = risk.level === 'urgent' ? `${risk.reasons[0]}。` : '';
    return `${start}${context}${planText}增加負荷前請由醫療人員確認。`;
  }

  if (/追蹤|再發/.test(message)) {
    const item = tracking[0];
    return `${start}${item ? `${item.item}，狀態為「${item.status}」，查看日期至 ${short(item.due)}。${item.detail ?? ''}` : '目前沒有由現有紀錄產生的追蹤項目。'}`;
  }

  if (/趨勢|頻率|本週|幾次/.test(message)) {
    const week = trends.weekly.at(-1);
    return `${start}${week ? `最新紀錄的 ${short(week.weekStart)} 當週有 ${week.sessions} 次、共 ${week.minutes} 分鐘。` : '目前沒有可整理的週運動紀錄。'}${planText}`;
  }

  return `${start}${report.summary}你可以問近期中止、現有安排、醫療確認或後續追蹤。`;
}
