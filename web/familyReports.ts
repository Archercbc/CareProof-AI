import type { DemoSnapshot } from '../shared/demo.js';
import { familyWeeks } from '../shared/familyAgent.js';
import { latestFirst } from './sessionAnalytics.js';

function offsetDate(date: string, days: number) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

export function familyReports(snapshot: DemoSnapshot) {
  const { current, history } = familyWeeks(snapshot);
  if (!current) return [];

  // 趨勢保留最近六個日曆週的空週，更早有紀錄的週仍可從日期選單開啟。
  const summaries = new Map(history.map((week) => [week.weekStart, week]));
  const starts = new Set(summaries.keys());
  for (let i = 0; i < 6; i++) starts.add(offsetDate(current.weekStart, -7 * i));

  const shareCare = snapshot.familyCanViewCareStatus !== false;
  const notes = shareCare
    ? snapshot.agentLog.filter(({ agent, kind }) => agent === 'family' && kind === 'agent')
      .sort((a, b) => b.time.localeCompare(a.time))
    : [];
  return [...starts].sort().reverse().map((start) => {
    const sunday = offsetDate(start, 6);
    const week = summaries.get(start);
    const end = week?.through ?? sunday;
    const comparableDate = offsetDate(end, -7);
    const prior = summaries.get(offsetDate(start, -7))?.records.filter(({ date }) => date <= comparableDate) ?? [];
    const inWeek = (time: string) => time.slice(0, 10) >= start && time.slice(0, 10) <= end;
    const records = week?.records ?? [];
    const ids = new Set(records.map(({ id }) => id));
    const note = notes.find(({ time }) => inWeek(time));
    const alerts = shareCare
      ? snapshot.alerts.filter(({ time, sessionId }) => inWeek(time) && ids.has(sessionId))
        .map(({ id, time, title, resolution }) => ({ id, date: time.slice(0, 10), title, resolution }))
      : [];
    const sessions = latestFirst(records)
      .map(({ id, date, time, equipment, durationMinutes, targetMinutes, missingMinutes, gap, stoppedEarly }) =>
        ({ id, date, time, equipment, durationMinutes, targetMinutes, missingMinutes, gap, stoppedEarly }));
    const count = week?.sessions ?? 0;
    const minutes = week?.minutes ?? 0;
    const planned = week?.planned;

    return {
      start, end, partial: end < sunday, sessions, alerts, count, minutes,
      completed: week?.completed ?? 0,
      stopped: week?.stopped ?? 0,
      percent: count && planned ? Math.min(100, Math.round(100 * count / planned)) : null,
      change: count && prior.length ? minutes - prior.reduce((sum, session) => sum + session.durationMinutes, 0) : null,
      missingMinutes: sessions.reduce((sum, session) => sum + session.missingMinutes, 0),
      agent: note && { date: note.time.slice(0, 10), title: note.title, detail: note.detail },
      // 配戴待辦只有最新狀態，跨週仍顯示在本週，不回填歷史週報。
      taskStatus: shareCare && start === current.weekStart ? snapshot.task?.status : undefined,
    };
  });
}