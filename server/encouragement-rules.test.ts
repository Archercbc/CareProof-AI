import assert from 'node:assert/strict';
import test from 'node:test';
import type { Session } from '../shared/demo.js';
import { evaluateEncouragement, lastCompletedWeek } from '../shared/encouragement.js';

const beforeClose = Date.parse('2026-11-29T23:59:59+08:00');
const afterClose = Date.parse('2026-11-30T00:00:00+08:00');
const rule = { enabled: true, minWeeklySessions: 2, maxWeeklyMinutes: 30 };
type Practice = Parameters<typeof evaluateEncouragement>[0];

function recorded(id: string, date: string): Session {
  return {
    id, date, time: '10:00', equipment: 'cycle', durationMinutes: 20, targetMinutes: 20, missingMinutes: 0, gap: null,
    samples: [], source: '設備', conditions: '', avgBpm: 90, peakBpm: 99, avgRpm: null, avgWatts: null, avgMets: 2.5,
    workKj: 20, rpe: 2, before: null, after: null, strength: [], stoppedEarly: false, stopReason: null,
  };
}

function practice(patch: Partial<Practice> = {}): Practice {
  return {
    sessions: [recorded('one', '2026-11-24')], alerts: [], intake: [], help: null, task: null,
    plan: { startDate: '2026-11-02', weeklySessions: 4, minutesPerSession: 20, metsLow: 2, metsHigh: 3,
      bpmCeiling: 125, confirmedBy: '照護團隊', note: '' },
    ...patch,
  };
}

test('以台北星期一為邊界，評估週結束後的紀錄', () => {
  assert.equal(lastCompletedWeek(beforeClose), '2026-11-16');
  assert.equal(lastCompletedWeek(afterClose), '2026-11-23');
  const state = practice({ sessions: [recorded('one', '2026-11-24'), recorded('next', '2026-11-30')] });
  assert.deepEqual(evaluateEncouragement(state, rule, '2026-11-23', afterClose), {
    weekStart: '2026-11-23', weekEnd: '2026-11-29', sessions: 1, minutes: 20, status: 'below-plan',
  });
  assert.equal(evaluateEncouragement(state, rule, '2026-11-30', afterClose).status, 'insufficient-data');
});

test('缺測、沒有運動計畫或沒有可靠紀錄均不推斷運動不足，近期自述不適暫緩鼓勵', () => {
  const assess = (state: Practice) => evaluateEncouragement(state, rule, '2026-11-23', afterClose).status;
  assert.equal(assess(practice({ sessions: [] })), 'insufficient-data');
  assert.equal(assess(practice({ plan: null })), 'insufficient-data');
  assert.equal(assess(practice({ sessions: [{ ...recorded('gap', '2026-11-25'), missingMinutes: 1 }] })), 'insufficient-data');
  assert.equal(assess(practice({ help: { status: 'notified', recipient: '' } })), 'hold');
  assert.equal(assess(practice({ sessions: [
    { ...recorded('stop', '2026-11-25'), stoppedEarly: true, stopReason: 'fatigue' },
  ] })), 'hold');
  assert.equal(assess(practice({ sessions: [recorded('one', '2026-11-24'), recorded('two', '2026-11-25')] })), 'above-plan');
});
