import type { DemoSnapshot } from './demo.js';

export const encouragementLimits = { sessions: 70, minutes: 10_080 } as const;

export type EncouragementRule = {
  enabled: boolean;
  minWeeklySessions: number;
  maxWeeklyMinutes: number;
};

export type EncouragementAssessment = {
  weekStart: string;
  weekEnd: string;
  sessions: number;
  minutes: number;
  status: 'insufficient-data' | 'below-plan' | 'within-plan' | 'above-plan' | 'hold';
};

export type EncouragementEvent = {
  weekStart: string;
  weekEnd: string;
  kind: 'encouragement' | 'below-plan' | 'above-plan';
  createdAt: string;
  message: string;
};

export type EncouragementView = {
  rule: EncouragementRule | null;
  canEdit: boolean;
  latest: EncouragementAssessment | null;
  preview: EncouragementAssessment | null;
  events: EncouragementEvent[];
  hasElderAccount: boolean;
};

const taipei = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
});
const dayMs = 86_400_000;

export function taipeiDateIso(timestampMs: number): string {
  return taipei.format(timestampMs);
}

export function addCalendarDays(date: string, days: number): string {
  return new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);
}

export function mondayOf(date: string): string {
  const weekday = new Date(date).getUTCDay();
  return addCalendarDays(date, -((weekday + 6) % 7));
}

export function lastCompletedWeek(now: number): string {
  return addCalendarDays(mondayOf(taipei.format(now)), -7);
}

export function endOfWeek(weekStart: string): number {
  return Date.parse(addCalendarDays(weekStart, 7) + 'T00:00:00+08:00');
}

type Practice = Pick<DemoSnapshot, 'sessions' | 'plan' | 'alerts' | 'intake' | 'task' | 'help'>;

export function evaluateEncouragement(
  snapshot: Practice, rule: EncouragementRule, weekStart: string, now: number,
  { reviewSafety = true }: { reviewSafety?: boolean } = {},
): EncouragementAssessment {
  const weekEnd = addCalendarDays(weekStart, 6);
  const period = snapshot.sessions.filter(({ date }) => date >= weekStart && date <= weekEnd);
  const evidence = { weekStart, weekEnd, sessions: period.length, minutes: period.reduce((sum, { durationMinutes }) => sum + durationMinutes, 0) };
  const result = (status: EncouragementAssessment['status']) => ({ ...evidence, status });
  const { plan, help, task, alerts, intake } = snapshot;
  if (endOfWeek(weekStart) > now || !plan || plan.startDate > weekStart || !period.length) return result('insufficient-data');

  // 已有的運動時間足以判斷超出設定值。這一類事件只交給照護團隊。
  if (evidence.minutes > rule.maxWeeklyMinutes) return result('above-plan');
  if (evidence.sessions >= rule.minWeeklySessions) return result('within-plan');

  if (reviewSafety) {
    // 發送前也要考慮週結束以來新發生的中止、心率警示或尚待處理的照護事件。
    const recentStop = snapshot.sessions.some(({ date, time, stoppedEarly, peakBpm }) =>
      date >= weekStart && Date.parse(`${date}T${time}:00+08:00`) <= now
      && (stoppedEarly || (peakBpm !== null && peakBpm > plan.bpmCeiling)));
    const recentWarning = alerts.some(({ level, time }) =>
      level === 'stop' && time.slice(0, 10) >= weekStart && Date.parse(time) <= now);
    if (help?.status === 'notified' || (task && task.status !== 'closed') || recentStop || recentWarning) return result('hold');
  }

  const sessionIds = new Set(period.map(({ id }) => id));
  const unreliable = intake.some(({ check, sessionId, receivedAt }) =>
    check !== 'complete' && check !== 'duplicate'
    && (sessionId ? sessionIds.has(sessionId) : receivedAt.slice(0, 10) >= weekStart && receivedAt.slice(0, 10) <= weekEnd));
  return result(unreliable || period.some(({ missingMinutes, gap }) => missingMinutes > 0 || gap !== null)
    ? 'insufficient-data' : 'below-plan');
}
