import assert from 'node:assert/strict';
import test from 'node:test';
import { familyReports } from '../web/familyReports.js';
import { initialState, snapshot } from './demo.js';

const data = snapshot(initialState());

test('週一開始，截至示範場次當天，只和上週相同天數比較，缺測仍計入運動時間', () => {
  const [current, last, earlier] = familyReports(data);
  assert.deepEqual([current.start, current.end, current.partial], ['2026-11-16', '2026-11-18', true]);
  assert.deepEqual([current.count, current.minutes, current.percent, current.missingMinutes], [3, 53, 75, 4]);
  assert.equal(current.change, 23); // 上週一至三為 12 + 18 分鐘
  assert.deepEqual(current.sessions.map(({ date }) => date), ['2026-11-18', '2026-11-17', '2026-11-16']);
  assert.deepEqual([last.start, last.end, last.partial], ['2026-11-09', '2026-11-15', false]);
  assert.deepEqual([last.count, last.minutes, last.percent, last.change], [5, 76, 100, 12]);
  assert.equal(earlier.missingMinutes, 2);
});

test('提醒必須同週且屬於該週場次，只引用家屬 Agent 在截止日前的最新摘要', () => {
  const entry = data.agentLog.find(({ agent }) => agent === 'family')!;
  const reminder = data.alerts.find(({ sessionId }) => sessionId === 'TSX-010')!;
  const [current, last] = familyReports({
    ...data,
    task: { id: 'private-id', status: 'pending', report: 'private-note', due: '', owner: 'private-owner' },
    alerts: [
      ...data.alerts,
      { ...reminder, time: '2026-11-19T00:00:00+08:00', title: '尚未發生' },
      { ...reminder, sessionId: 'TSX-007', title: '其他週場次' },
    ],
    agentLog: [
      { ...entry, agent: 'care', title: '其他角色' },
      { ...entry, kind: 'human', title: '人工紀錄' },
      { ...entry, time: '2026-11-19T08:00:00+08:00', title: '隔天回訪' },
      { ...entry, time: '2026-11-16T08:00:00+08:00', title: '較舊的摘要' },
      entry,
    ],
  });
  assert.deepEqual(current.alerts.map(({ title }) => title), ['自覺費力偏高']);
  assert.deepEqual(last.alerts.map(({ title }) => title), ['運動中心率超過安全上限']);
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
    ...data, plan: null,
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
  assert.deepEqual(familyReports({ ...data, scenarioSessionId: 'unknown' }), []);
});
