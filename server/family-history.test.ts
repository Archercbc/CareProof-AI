import assert from 'node:assert/strict';
import test from 'node:test';
import { seedDemo } from './db/demo-store.js';
import { openTestDb } from './db/testing.js';
import { createDemo, initialState, snapshot } from './demo.js';
import { seedCase } from './setup/seed.js';

test('王奶奶的六週運動量按週一分組，家屬摘要截至情境日，不預先計入回訪', () => {
  const demo = snapshot(initialState());
  assert.equal(demo.scenarioSessionId, 'TSX-012');
  assert.equal(demo.followUpSessionId, 'TSX-013');
  assert.deepEqual(demo.sessions.slice(0, 13).map(({ id, date }) => [id, date]), [
    ['TSX-013', '2026-11-19'], ['TSX-012', '2026-11-18'], ['TSX-011', '2026-11-17'], ['TSX-010', '2026-11-16'],
    ['TSX-009', '2026-11-14'], ['TSX-008', '2026-11-13'], ['TSX-007', '2026-11-12'], ['TSX-006', '2026-11-10'],
    ['TSX-005', '2026-11-09'], ['TSX-004', '2026-11-08'], ['TSX-003', '2026-11-06'], ['TSX-002', '2026-11-04'],
    ['TSX-001', '2026-11-02'],
  ]);
  const days = ['10-12', '10-19', '10-26', '11-02', '11-09', '11-16', '11-19'].map((day) => '2026-' + day);
  const weeks = days.slice(0, -1).map((start, index) => {
    const sessions = demo.sessions.filter(({ date }) => date >= start && date < days[index + 1]);
    return [
      sessions.length,
      sessions.reduce((minutes, item) => minutes + item.durationMinutes, 0),
      sessions.reduce((minutes, item) => minutes + item.missingMinutes, 0),
    ];
  });
  assert.deepEqual(weeks, [[3, 32, 0], [4, 53, 3], [4, 60, 0], [4, 64, 2], [5, 76, 0], [3, 53, 4]]);
  const gap = demo.sessions.find(({ date }) => date === '2026-10-23');
  assert(gap);
  assert.deepEqual(gap.samples.filter(({ bpm }) => bpm === null).map(({ minute }) => minute), [5, 6, 7]);
});

test('家屬每週有一筆可對照當日場次的行動，分鐘數與缺測來自同一場紀錄', () => {
  const demo = snapshot(initialState());
  const entries = demo.agentLog.filter(({ agent }) => agent === 'family');
  assert.deepEqual(entries.map(({ time }) => time.slice(0, 10)), [
    '2026-11-18', '2026-11-12', '2026-11-08', '2026-10-31', '2026-10-23', '2026-10-17',
  ]);
  for (const { detail, time } of entries) {
    const session = demo.sessions.find(({ date, id }) => date === time.slice(0, 10) && detail.includes(id));
    assert(session, detail);
    const minutes = [...detail.matchAll(/(\d+) 分鐘/g)].map((match) => Number(match[1]));
    assert(minutes.includes(session.durationMinutes), detail);
    if (session.missingMinutes) assert(minutes.includes(session.missingMinutes), detail);
  }
});

test('既有個案重跑種子保留原紀錄，明確重設示範才載入完整六週', async (t) => {
  const db = await openTestDb(t);
  const original = initialState();
  original.sessions = original.sessions.slice(0, 13);
  original.agentLog = original.agentLog.filter(({ id }) => id <= 'AG-08');
  await seedDemo(db, 'CP-001', new Date().toISOString(), () => original);
  assert.equal((await seedCase(db, Date.now)).demo, false);
  const demo = await createDemo({ db, now: Date.now });
  const before = await demo.snapshot();
  assert.equal(before.sessions.length, 13);
  assert.equal(before.agentLog.length, 8);
  await demo.apply({ action: 'reset', role: 'elder' });
  const after = await demo.snapshot();
  assert.deepEqual(after.sessions.slice(0, 13), before.sessions);
  assert.equal(after.sessions.length, 24);
  assert.equal(after.agentLog.filter(({ agent }) => agent === 'family').length, 6);
  assert.equal((await demo.verify({ role: 'elder', versionId: 'v1', mode: 'original' })).sourceValid, true);
});
