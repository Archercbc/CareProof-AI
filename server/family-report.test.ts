import assert from 'node:assert/strict';
import test from 'node:test';
import { familyReports } from '../web/familyReports.js';
import { initialLinks } from './access.js';
import { openTestDb } from './db/testing.js';
import { createDemo, initialState, snapshot } from './demo.js';
import { seedCase } from './setup/seed.js';
import { project } from './workspace.js';

const data = snapshot(initialState());

test('家屬週報不因補登而倒退，配戴待辦只顯示目前狀態', async (t) => {
  const db = await openTestDb(t);
  await seedCase(db, Date.now);
  const demo = await createDemo({ db, now: Date.now });
  const [link] = await initialLinks(db, data.person.id, Date.now(), ['family']);
  const draft = (date: string) => ({
    date, time: '09:40', equipment: 'cycle' as const, durationMinutes: 20,
    resistance: 2, rpm: 48, bpm: 96, rpe: 4, strength: null,
  });
  await demo.apply({ role: 'elder', action: 'report', note: '手環鬆了' });
  await demo.recordSessions([draft('2026-12-08')]);
  await demo.recordSessions([draft('2026-11-25'), draft('2026-10-20')]);
  const view = project(await demo.snapshot(), false, link, []);
  assert.equal(view.followUpSessionId, '');
  assert.equal(view.sessions.find(({ id }) => id === view.scenarioSessionId)?.date, '2026-10-20');
  const reports = familyReports(view);
  assert.equal(reports[0].end, '2026-12-08');
  assert.deepEqual(reports.filter(({ count }) => count).map(({ start }) => start), [
    '2026-12-07', '2026-11-23', '2026-11-16', '2026-11-09', '2026-11-02', '2026-10-26', '2026-10-19', '2026-10-12',
  ]);
  assert.equal(reports.find(({ start }) => start === '2026-10-19')?.count, 5);
  assert.equal(reports.find(({ start }) => start === '2026-11-16')?.count, 4);
  assert.equal(reports[0].taskStatus, 'pending');
  assert(reports.slice(1).every(({ taskStatus }) => taskStatus === undefined));
});

test('只補登早期場次時，家屬週報仍包含本週已完成的回訪', () => {
  const state = initialState();
  const older = { ...state.sessions[0], id: 'backfill', date: '2026-10-20' };
  state.focusSessionId = older.id;
  state.sessions.unshift(older);
  state.extraIntake.push({ ...data.intake[0], id: 'backfill-intake', sessionId: older.id, receivedAt: '2026-10-20T09:40:00+08:00' });
  const familyLink = {
    id: 'test-family-link',
    account: { id: 'family', username: 'family', name: '王雅君', role: 'family' as const, organization: null, scopes: ['exercise-summary' as const, 'care-status' as const] },
    caseId: data.person.id,
    scopes: ['exercise-summary' as const, 'care-status' as const],
    grantedAt: '2026-11-01T00:00:00.000Z',
    expiresAt: '2027-01-01T00:00:00.000Z',
    notifications: false,
    status: 'active' as const,
    revokedAt: null,
  };
  const [current] = familyReports(project(snapshot(state), false, familyLink, []));
  assert.deepEqual([current.end, current.count, current.minutes], ['2026-11-19', 4, 64]);
});

test('週一開始，截至已完成的回訪，只和上週相同天數比較，缺測仍計入運動時間', () => {
  const [current, last, earlier] = familyReports(data);
  assert.deepEqual([current.start, current.end, current.partial], ['2026-11-16', '2026-11-19', true]);
  assert.deepEqual([current.count, current.minutes, current.percent, current.missingMinutes], [4, 64, 100, 0]);
  assert.equal(current.change, 14); // 上週一至四為 12 + 18 + 20 分鐘
  assert.deepEqual(current.sessions.map(({ date }) => date), ['2026-11-19', '2026-11-18', '2026-11-17', '2026-11-16']);
  assert.deepEqual([last.start, last.end, last.partial], ['2026-11-09', '2026-11-15', false]);
  assert.deepEqual([last.count, last.minutes, last.percent, last.change], [5, 86, 100, 22]);
  assert.deepEqual([earlier.minutes, earlier.missingMinutes], [64, 2]);
});

test('提醒必須同週且屬於該週場次，只引用家屬 Agent 在截止日前的最新摘要', () => {
  const entry = data.agentLog.find(({ agent }) => agent === 'family')!;
  const reminder = data.alerts.find(({ sessionId }) => sessionId === 'TSX-010')!;
  const [current, last] = familyReports({
    ...data,
    task: { id: 'private-id', status: 'pending', report: 'private-note', due: '', owner: 'private-owner' },
    alerts: [
      ...data.alerts,
      { ...reminder, time: '2026-11-20T00:00:00+08:00', title: '尚未發生' },
      { ...reminder, sessionId: 'TSX-007', title: '其他週場次' },
    ],
    agentLog: [
      { ...entry, agent: 'care', title: '其他角色' },
      { ...entry, kind: 'human', title: '人工紀錄' },
      { ...entry, time: '2026-11-20T08:00:00+08:00', title: '截止後回訪' },
      { ...entry, time: '2026-11-16T08:00:00+08:00', title: '較舊的摘要' },
      entry,
    ],
  });
  assert.deepEqual(current.alerts.map(({ id }) => id).sort(), ['ALT-01', 'ALT-02']);
  assert.deepEqual(last.alerts, []);
  assert.equal(current.agent?.title, entry.title);
  assert.equal(current.agent?.detail, entry.detail);
  assert.equal(last.agent, undefined);
  assert.equal(current.taskStatus, 'pending');
  assert.equal(last.taskStatus, undefined);
  assert.doesNotMatch(JSON.stringify(current), /private-|avgBpm|samples|conditions|notified|peakBpm/);
});

test('六週趨勢跨年保留空週，缺少資料或計畫不推算進度，也能查閱更早的紀錄', () => {
  const base = data.sessions.find(({ id }) => id === data.scenarioSessionId)!;
  const reports = familyReports({
    ...data, plan: null, familyReportThrough: '2027-01-03',
    sessions: [
      { ...base, date: '2027-01-03' },
      { ...base, id: 'older', date: '2026-11-02' },
    ],
  });
  assert.deepEqual(reports.slice(0, 6).map(({ start }) => start), [
    '2026-12-28', '2026-12-21', '2026-12-14', '2026-12-07', '2026-11-30', '2026-11-23',
  ]);
  assert.equal(reports[0].partial, false);
  assert.equal(reports[0].percent, null);
  assert.equal(reports[0].change, null);
  assert.equal(reports[1].count, 0);
  assert.equal(reports[1].percent, null);
  assert.equal(reports.at(-1)?.start, '2026-11-02');
  assert.equal(familyReports({ ...data, scenarioSessionId: 'unknown' })[0]?.end, '2026-11-19');
  assert.deepEqual(familyReports({ ...data, sessions: [] }), []);
  assert.deepEqual(familyReports({ ...data, familyReportThrough: '2027-01-03' }), []);
});
