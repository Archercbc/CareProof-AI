import type { DemoSnapshot, Session } from '../shared/demo.js';
import { weekStart, weekSummary } from './sessionAnalytics.js';

function offsetDate(date: string, days: number) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

export function familyReports(snapshot: DemoSnapshot) {
  const today = snapshot.sessions.find(({ id }) => id === snapshot.scenarioSessionId)?.date;
  if (!today) return [];

  // 趨勢保留最近六個日曆週的空週，更早有紀錄的週仍可從日期選單開啟。
  const current = weekStart(today);
  const groups = new Map<string, Session[]>();
  for (let i = 0; i < 6; i++) groups.set(offsetDate(current, -7 * i), []);
  for (const session of snapshot.sessions) {
    if (session.date > today) continue;
    const start = weekStart(session.date);
    if (!groups.has(start)) groups.set(start, []);
    groups.get(start)!.push(session);
  }

  const notes = snapshot.agentLog.filter(({ agent, kind }) => agent === 'family' && kind === 'agent')
    .sort((a, b) => b.time.localeCompare(a.time));
  return [...groups.keys()].sort().reverse().map((start) => {
    const sunday = offsetDate(start, 6);
    const end = start === current ? today : sunday;
    const week = weekSummary(groups.get(start)!, snapshot.plan, end);
    const prior = weekSummary(groups.get(offsetDate(start, -7)) ?? [], snapshot.plan, offsetDate(end, -7));
    const inWeek = (time: string) => time.slice(0, 10) >= start && time.slice(0, 10) <= end;
    const ids = new Set(week.sessions.map(({ id }) => id));
    const note = notes.find(({ time }) => inWeek(time));
    const alerts = snapshot.alerts.filter(({ time, sessionId }) => inWeek(time) && ids.has(sessionId))
      .map(({ id, time, title, resolution }) => ({ id, date: time.slice(0, 10), title, resolution }));
    const sessions = week.sessions.sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time))
      .map(({ id, date, time, equipment, durationMinutes, targetMinutes, missingMinutes, gap, stoppedEarly }) =>
        ({ id, date, time, equipment, durationMinutes, targetMinutes, missingMinutes, gap, stoppedEarly }));

    return {
      start, end, partial: end < sunday, sessions, alerts,
      count: week.count, minutes: week.minutes,
      percent: week.count && snapshot.plan?.weeklySessions ? week.percent : null,
      change: week.count && prior.count ? week.minutes - prior.minutes : null,
      missingMinutes: sessions.reduce((sum, session) => sum + session.missingMinutes, 0),
      agent: note && { date: note.time.slice(0, 10), title: note.title, detail: note.detail },
      // 配戴待辦是目前狀態，沒有歷史快照，僅放在含有原始照護場次的本週。
      taskStatus: start === current && ids.has(snapshot.versionSessionId) ? snapshot.task?.status : undefined,
    };
  });
}
