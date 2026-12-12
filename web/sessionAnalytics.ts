import type { Equipment, ExercisePlan, Session } from '../shared/demo.js';
import {
  planSummary,
  round1,
  selectPlanScopeSessions,
  shiftDateIso,
  summarizeSessionStats,
  weekStart,
  zoneMinutes,
  type PlanScopeSelection,
  type PlanSummary,
  type SessionStatsSummary,
  type Zones,
} from '../shared/sessionStats.js';
import type { IconName } from './icon';

export {
  planSummary,
  round1,
  selectPlanScopeSessions,
  summarizeSessionStats,
  weekStart,
  zoneMinutes,
  type PlanScopeSelection,
  type PlanSummary,
  type SessionStatsSummary,
  type Zones,
};

export type DatedSession = Pick<Session, 'date' | 'durationMinutes' | 'missingMinutes' | 'conditions'>;

export const equipmentInfo: Record<Equipment, { label: string; icon: IconName; color: string }> = {
  cycle: { label: '騎乘訓練台', icon: 'bike', color: '#496e60' },
  arm: { label: '手搖機', icon: 'arm', color: '#b07a3e' },
  strength: { label: '數位重訓', icon: 'dumbbell', color: '#5b6f8f' },
};

export function latestFirst<T extends { date: string; time?: string }>(sessions: readonly T[]) {
  return [...sessions].sort((left, right) => right.date.localeCompare(left.date)
    || (right.time ?? '').localeCompare(left.time ?? ''));
}

export function recordedPercent(session: Pick<DatedSession, 'durationMinutes' | 'missingMinutes'>) {
  const { durationMinutes, missingMinutes } = session;
  if (durationMinutes <= 0) return null;
  return Math.round((100 * (durationMinutes - missingMinutes)) / durationMinutes);
}

export function isSinglePointHeartRate(
  session: Pick<Session, 'samples' | 'durationMinutes' | 'avgBpm'>,
): boolean {
  return session.samples.length === 1 && session.durationMinutes > 1 && session.avgBpm !== null;
}

export function heartRateCoverageLabel(
  session: Pick<Session, 'samples' | 'durationMinutes' | 'missingMinutes' | 'avgBpm' | 'peakBpm'>,
): string {
  if (isSinglePointHeartRate(session)) return '單點人工量測';
  const hasAnyBpm =
    session.avgBpm !== null ||
    session.peakBpm !== null ||
    session.samples.some((sample) => sample.bpm !== null);
  if (!hasAnyBpm) return '無心率明細';
  const pct = recordedPercent(session);
  return pct === null ? '無心率明細' : `心率覆蓋 ${pct}%`;
}

export function weeklyActivity(sessions: readonly Pick<Session, 'date' | 'durationMinutes' | 'equipment'>[], throughDate: string) {
  if (Number.isNaN(Date.parse(throughDate))) return [];
  return Array.from({ length: 7 }, (_, index) => {
    const date = shiftDateIso(throughDate, index - 6);
    const today = sessions.filter((session) => session.date === date);
    return {
      date,
      count: today.length,
      minutes: today.reduce((sum, session) => sum + session.durationMinutes, 0),
      equipment: today.map((session) => session.equipment),
    };
  });
}

export function compactDate(date: string) {
  return date.slice(5).replace('-', '/');
}

const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
export function weekday(date: string) {
  return weekdays[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

// 本週遵從度：已完成場次、分鐘與醫療團隊安排相比
export function weekSummary(sessions: readonly Session[], plan: ExercisePlan | null, throughDate: string) {
  const start = weekStart(throughDate);
  const week = sessions.filter((session) => session.date >= start && session.date <= throughDate);
  const minutes = week.reduce((sum, session) => sum + session.durationMinutes, 0);
  const targetSessions = plan?.weeklySessions ?? 4;
  const targetMinutes = targetSessions * (plan?.minutesPerSession ?? 20);
  return {
    start,
    sessions: week,
    count: week.length,
    minutes,
    targetSessions,
    targetMinutes,
    percent: Math.min(100, Math.round(100 * week.length / targetSessions)),
  };
}

export function previousWeek(sessions: readonly Session[], plan: ExercisePlan | null, throughDate: string) {
  const start = weekStart(throughDate);
  return weekSummary(sessions.filter((session) => session.date < start), plan, shiftDateIso(start, -1));
}

// METs 的白話說法：以日常活動比喻運動強度
export function metsPlain(mets: number) {
  if (mets < 2) return '像在家慢慢走動';
  if (mets < 3) return '像平地散步';
  if (mets < 4) return '像平地快走';
  if (mets < 5) return '像快走上小坡';
  return '像爬樓梯';
}

// 熱量估計：METs × 體重 × 小時
export function kcal(session: Pick<Session, 'avgMets' | 'durationMinutes'>, weightKg = 57) {
  return Math.round(session.avgMets * weightKg * session.durationMinutes / 60);
}

export type QualityFilter = 'all' | 'complete' | 'gap';

export function filterSessions<T extends DatedSession>(
  sessions: readonly T[],
  condition: string,
  quality: QualityFilter,
) {
  return latestFirst(sessions.filter((session) => {
    const matchesCondition = !condition || session.conditions === condition;
    const matchesQuality = quality === 'all' || (quality === 'complete' ? session.missingMinutes === 0 : session.missingMinutes > 0);
    return matchesCondition && matchesQuality;
  }));
}
