import type { Equipment, ExercisePlan, Session } from '../shared/demo.js';
import type { IconName } from './icon';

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

function shiftDate(date: string, days: number) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

export function weeklyActivity(sessions: readonly Pick<Session, 'date' | 'durationMinutes' | 'equipment'>[], throughDate: string) {
  if (Number.isNaN(Date.parse(throughDate))) return [];
  return Array.from({ length: 7 }, (_, index) => {
    const date = shiftDate(throughDate, index - 6);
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

// 以星期一為一週起點
export function weekStart(date: string) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return shiftDate(date, -((day + 6) % 7));
}

// 本期按連續日曆週計算，從計畫起日算到最新一場，包含沒有紀錄的週。
export function planSummary(sessions: readonly Session[], plan: ExercisePlan | null) {
  const current = plan ? sessions.filter(({ date }) => date >= plan.startDate) : [];
  const end = current.reduce((latest, { date }) => date > latest ? date : latest, '');
  const weeks = plan && end
    ? 1 + (Date.parse(weekStart(end)) - Date.parse(weekStart(plan.startDate))) / (7 * 86400000)
    : 0;
  const targetSessions = weeks * (plan?.weeklySessions ?? 0);
  const percent = targetSessions ? Math.round(100 * current.length / targetSessions) : null;
  // 人工單點和設備逐分鐘紀錄都可確認超限讀值，不能從單點推算持續時間。
  const counts = plan ? current.map(({ samples }) =>
    samples.filter(({ bpm }) => bpm !== null && bpm > plan.bpmCeiling).length) : [];
  const overCeiling = { readings: counts.reduce((sum, count) => sum + count, 0), sessions: counts.filter(Boolean).length };
  return { sessions: current, end, weeks, targetSessions, percent, overCeiling };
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
  return weekSummary(sessions.filter((session) => session.date < start), plan, shiftDate(start, -1));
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

export type Zones = { easy: number; target: number; hard: number };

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
