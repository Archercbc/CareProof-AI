import type { ExercisePlan, Session } from './demo.js';

export type Zones = { easy: number; target: number; hard: number };

export type PlanSummary = {
  sessions: Session[];
  end: string;
  weeks: number;
  targetSessions: number;
  percent: number | null;
  overCeiling: { readings: number; sessions: number };
};

export type PlanScopeSelection = {
  scope: 'plan' | 'all';
  sessions: Session[];
  prePlanCount: number;
  totalCount: number;
};

export type SessionStatsSummary = {
  count: number;
  totalMinutes: number;
  totalWorkKj: number;
  avgMets: number | null;
  zones: Zones;
  targetZonePercent: number;
  overReadings: number;
  overSessionCount: number;
  gapSessionCount: number;
  totalGapMinutes: number;
};

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function shiftDateIso(date: string, days: number): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

// 以星期一為一週起點
export function weekStart(date: string): string {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return shiftDateIso(date, -((day + 6) % 7));
}

// 依每分鐘 METs 分成「輕鬆、剛好、偏累」三區；沒有逐分鐘資料時以平均值估計
export function zoneMinutes(session: Session, plan: ExercisePlan | null): Zones {
  const low = plan?.metsLow ?? 2.5;
  const high = plan?.metsHigh ?? 4;
  const zones = { easy: 0, target: 0, hard: 0 };
  const minutes = session.samples.slice(0, -1);
  if (!minutes.length) {
    const zone = session.avgMets < low ? 'easy' : session.avgMets > high ? 'hard' : 'target';
    zones[zone] = session.durationMinutes;
    return zones;
  }
  for (const { mets } of minutes) {
    if (mets === null) continue;
    if (mets < low) zones.easy += 1;
    else if (mets > high) zones.hard += 1;
    else zones.target += 1;
  }
  return zones;
}

// 本期按連續日曆週計算，從計畫起日算到最新一場，包含沒有紀錄的週。
export function planSummary(sessions: readonly Session[], plan: ExercisePlan | null): PlanSummary {
  const current = plan ? sessions.filter(({ date }) => date >= plan.startDate) : [];
  const end = current.reduce((latest, { date }) => (date > latest ? date : latest), '');
  const weeks = plan && end
    ? 1 + Math.round((Date.parse(weekStart(end)) - Date.parse(weekStart(plan.startDate))) / (7 * 86400000))
    : 0;
  const targetSessions = weeks * (plan?.weeklySessions ?? 0);
  const percent = targetSessions ? Math.round((100 * current.length) / targetSessions) : null;
  // 人工單點和設備逐分鐘紀錄都可確認超限讀值，不能從單點推算持續時間。
  const counts = plan
    ? current.map(({ samples }) => samples.filter(({ bpm }) => bpm !== null && bpm > plan.bpmCeiling).length)
    : [];
  const overCeiling = {
    readings: counts.reduce((sum, count) => sum + count, 0),
    sessions: counts.filter(Boolean).length,
  };
  return { sessions: current, end, weeks, targetSessions, percent, overCeiling };
}

export function selectPlanScopeSessions(
  sessions: readonly Session[],
  plan: ExercisePlan | null,
): PlanScopeSelection {
  const sorted = [...sessions].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  const current = plan ? sorted.filter(({ date }) => date >= plan.startDate) : [];
  if (plan && current.length > 0) {
    return {
      scope: 'plan',
      sessions: current,
      prePlanCount: sorted.length - current.length,
      totalCount: sorted.length,
    };
  }
  return {
    scope: 'all',
    sessions: sorted,
    prePlanCount: 0,
    totalCount: sorted.length,
  };
}

export function summarizeSessionStats(
  sessions: readonly Session[],
  plan: ExercisePlan | null,
): SessionStatsSummary {
  const count = sessions.length;
  const totalMinutes = sessions.reduce((sum, item) => sum + item.durationMinutes, 0);
  const totalWorkKj = round1(sessions.reduce((sum, item) => sum + item.workKj, 0));
  const avgMets = count > 0
    ? round1(sessions.reduce((sum, item) => sum + item.avgMets, 0) / count)
    : null;
  const zones = sessions.reduce<Zones>((sum, item) => {
    const z = zoneMinutes(item, plan);
    return { easy: sum.easy + z.easy, target: sum.target + z.target, hard: sum.hard + z.hard };
  }, { easy: 0, target: 0, hard: 0 });
  const totalZone = zones.easy + zones.target + zones.hard;
  const targetZonePercent = totalZone > 0 ? Math.round((100 * zones.target) / totalZone) : 0;

  const overCounts = plan
    ? sessions.map(({ samples }) => samples.filter(({ bpm }) => bpm !== null && bpm > plan.bpmCeiling).length)
    : [];
  const overReadings = overCounts.reduce((sum, value) => sum + value, 0);
  const overSessionCount = overCounts.filter(Boolean).length;

  const gapSessions = sessions.filter((item) => item.missingMinutes > 0);
  const gapSessionCount = gapSessions.length;
  const totalGapMinutes = gapSessions.reduce((sum, item) => sum + item.missingMinutes, 0);

  return {
    count,
    totalMinutes,
    totalWorkKj,
    avgMets,
    zones,
    targetZonePercent,
    overReadings,
    overSessionCount,
    gapSessionCount,
    totalGapMinutes,
  };
}
