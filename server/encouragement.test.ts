import assert from 'node:assert/strict';
import test from 'node:test';
import { demoProfiles } from './access.js';
import { openTestDb, seedPushUsers } from './db/testing.js';
import { createDemo } from './demo.js';
import {
  listEncouragement, readEncouragement, runEncouragement, saveEncouragement,
} from './encouragement.js';
import { seedCase } from './setup/seed.js';

const enabledAt = Date.parse('2026-11-24T08:00:00+08:00');
const beforeClose = Date.parse('2026-11-29T23:59:59+08:00');
const afterClose = Date.parse('2026-11-30T00:00:00+08:00');
const rule = { enabled: true, minWeeklySessions: 2, maxWeeklyMinutes: 30 };
const coach = demoProfiles.find(({ id }) => id === 'coach')!;
const elder = demoProfiles.find(({ id }) => id === 'elder')!;

test('週結束後自動送到本人站內，同週重跑不重複，換綁帳號後不沿用先前收件人', async (t) => {
  const db = await openTestDb(t);
  await seedCase(db, () => enabledAt);
  await seedPushUsers(db);
  const demo = await createDemo({ db });
  await demo.recordSessions([{ date: '2026-11-24', time: '10:00', equipment: 'cycle', durationMinutes: 20,
    resistance: 1, rpm: 31, bpm: 91, rpe: 2, strength: null }]);
  await saveEncouragement(db, 'CP-001', coach, coach.authUserId, rule, enabledAt);

  assert.equal(await runEncouragement(db, beforeClose), 0);
  assert.deepEqual(await listEncouragement(db, 'CP-001', elder.authUserId), []);
  assert.equal(await runEncouragement(db, afterClose), 1);
  assert.equal(await runEncouragement(db, afterClose + 30_000), 0);
  const [event] = await listEncouragement(db, 'CP-001', elder.authUserId);
  assert.equal(event.kind, 'encouragement');
  assert.equal(event.weekStart, '2026-11-23');
  assert.match(event.message, /照原本的安排/);
  assert.equal((await readEncouragement(db, 'CP-001', afterClose, true)).events.length, 1);
  assert.deepEqual(await listEncouragement(db, 'CP-001', coach.authUserId), []);
  assert.deepEqual(await listEncouragement(db, 'CP-002', elder.authUserId), []);

  await db.query("update auth.users set created_at = created_at + interval '1 second' where id = $1", [elder.authUserId]);
  assert.deepEqual(await listEncouragement(db, 'CP-001', elder.authUserId), []);
});

test('設定生效前已結束的週不補送，撤權後規則不可再派送', async (t) => {
  const db = await openTestDb(t);
  await seedCase(db, () => enabledAt);
  await seedPushUsers(db);
  const demo = await createDemo({ db });
  await demo.recordSessions([{ date: '2026-11-24', time: '10:00', equipment: 'cycle', durationMinutes: 20,
    resistance: 1, rpm: 31, bpm: 91, rpe: 2, strength: null }]);
  await saveEncouragement(db, 'CP-001', coach, coach.authUserId, rule, afterClose);
  assert.equal(await runEncouragement(db, afterClose + 30_000), 0);
  await saveEncouragement(db, 'CP-001', coach, coach.authUserId, rule, enabledAt);
  await db.query("update access_links set revoked_at = $1 where case_id = 'CP-001' and account_id = 'coach'",
    [new Date(afterClose).toISOString()]);
  assert.equal(await runEncouragement(db, afterClose), 0);
  await assert.rejects(() => saveEncouragement(db, 'CP-001', coach, coach.authUserId, rule, afterClose), { status: 403 });
});

test('超出運動量門檻只留在照護團隊，未綁定長輩登入的個案也有低於安排紀錄', async (t) => {
  const db = await openTestDb(t);
  await seedCase(db, () => enabledAt);
  await seedCase(db, () => enabledAt, 'CP-002');
  await seedPushUsers(db);

  const entry = { date: '2026-11-24', time: '10:00', equipment: 'cycle' as const, durationMinutes: 20,
    resistance: 1, rpm: 31, bpm: 91, rpe: 2, strength: null };
  await (await createDemo({ db })).recordSessions([entry]);
  await (await createDemo({ db, caseId: 'CP-002' })).recordSessions([entry]);
  await saveEncouragement(db, 'CP-001', coach, coach.authUserId, { ...rule, maxWeeklyMinutes: 15 }, enabledAt);
  await saveEncouragement(db, 'CP-002', coach, coach.authUserId, rule, enabledAt);

  const concurrent = await Promise.all([runEncouragement(db, afterClose), runEncouragement(db, afterClose)]);
  assert.equal(concurrent.reduce((sum, count) => sum + count), 2);
  const ownerCase = await readEncouragement(db, 'CP-001', afterClose, true);
  assert.equal(ownerCase.events.length, 1);
  assert.equal(ownerCase.events[0].kind, 'above-plan');
  assert.match(ownerCase.events[0].message, /20 分鐘.*15 分鐘/);
  assert.deepEqual(await listEncouragement(db, 'CP-001', elder.authUserId), []);

  const otherCase = await readEncouragement(db, 'CP-002', afterClose, true);
  assert.equal(otherCase.hasElderAccount, false);
  assert.equal(otherCase.events.length, 1);
  assert.equal(otherCase.events[0].kind, 'below-plan');
  assert.deepEqual(await listEncouragement(db, 'CP-002', elder.authUserId), []);
});

test('只向具有照護權限的工作人員顯示求助導致的暫緩，排程仍不發送鼓勵', async (t) => {
  const db = await openTestDb(t);
  await seedCase(db, () => enabledAt);
  await seedPushUsers(db);
  const demo = await createDemo({ db });
  await demo.recordSessions([{ date: '2026-11-24', time: '10:00', equipment: 'cycle', durationMinutes: 20,
    resistance: 1, rpm: 31, bpm: 91, rpe: 2, strength: null }]);
  await saveEncouragement(db, 'CP-001', coach, coach.authUserId, rule, enabledAt);
  await demo.apply({ action: 'help' });

  assert.equal((await readEncouragement(db, 'CP-001', afterClose, true)).latest?.status, 'below-plan');
  assert.equal((await readEncouragement(db, 'CP-001', afterClose, true, true)).latest?.status, 'hold');
  assert.equal(await runEncouragement(db, afterClose), 0);
  assert.deepEqual(await listEncouragement(db, 'CP-001', elder.authUserId), []);
});

test('個案評估失敗會彙總回報，下一位個案仍完成評估', async (t) => {
  const db = await openTestDb(t);
  await seedCase(db, () => enabledAt);
  await seedCase(db, () => enabledAt, 'CP-002');
  await seedPushUsers(db);
  await (await createDemo({ db, caseId: 'CP-002' })).recordSessions([
    { date: '2026-11-24', time: '10:00', equipment: 'cycle', durationMinutes: 20,
      resistance: 1, rpm: 31, bpm: 91, rpe: 2, strength: null },
  ]);
  await saveEncouragement(db, 'CP-001', coach, coach.authUserId, rule, enabledAt);
  await saveEncouragement(db, 'CP-002', coach, coach.authUserId, rule, enabledAt);
  await db.query('delete from case_state where case_id = $1', ['CP-001']);

  await assert.rejects(() => runEncouragement(db, afterClose), (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors.length, 1);
    assert.match(error.errors[0].message, /CP-001/);
    return true;
  });
  const { events } = await readEncouragement(db, 'CP-002', afterClose, true);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'below-plan');
});
