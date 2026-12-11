import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { defaultReminders, type PhoneSubscription } from '../shared/reminders.js';
import { demoProfiles } from './access.js';
import { seedProfiles } from './db/profile-store.js';
import type { Db } from './db/db.js';
import { openTestDb, seedPushUsers } from './db/testing.js';
import { deliverDue, hasPhone, readReminders, saveReminders, subscribePhone, testPhone, unsubscribePhone } from './reminders.js';

const phone: PhoneSubscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/device1',
  keys: { p256dh: 'public', auth: 'secret' },
};
const midnight = Date.parse('2026-12-11T00:00:00+08:00');
const minute = 60_000;
const elder = demoProfiles.find((p) => p.id === 'elder')!;
const other = demoProfiles.find((p) => p.id === 'family')!;

async function fixture(t: TestContext) {
  const db = await openTestDb(t);
  await seedProfiles(db, demoProfiles);
  await seedPushUsers(db);
  return db;
}

test('本人換綁後即使改回原帳號，舊訂閱和未完成的重試也不會復活', async (t) => {
  const db = await fixture(t);
  await saveReminders(db, elder, [{ kind: 'medication', time: '00:00' }]);
  await subscribePhone(db, elder, phone);
  await deliverDue(db, midnight, async () => { throw new Error('offline'); });
  await db.exec("update profiles set auth_user_id = gen_random_uuid() where id = 'elder'");
  await assert.rejects(subscribePhone(db, elder, phone), { status: 403 });
  await assert.rejects(saveReminders(db, elder, []), { status: 403 });
  await db.query("update profiles set auth_user_id = $1 where id = 'elder'", [elder.authUserId]);
  let sent = 0;
  await deliverDue(db, midnight + minute, async () => { sent++; });
  assert.equal(sent, 0);
  assert.equal(await hasPhone(db, elder, phone), false);
});

test('停權、刪帳、同 UUID 重建後均不可用舊訂閱推播，查核暫斷時保留訂閱', async (t) => {
  const db = await fixture(t);
  await saveReminders(db, elder, [{ kind: 'water', time: '00:00' }]);
  let sent = 0;
  const send = async () => { sent++; };
  await subscribePhone(db, elder, phone);
  const unavailable = { query: async () => { throw new Error('offline'); } };
  await assert.rejects(deliverDue(db, midnight, send, unavailable), /offline/);
  assert.deepEqual(await db.query('select kind from careproof_notify.deliveries'), []);
  assert.equal(await hasPhone(db, elder, phone), true);
  await unsubscribePhone(db, elder, phone.endpoint);
  for (const change of ["banned_until = now() + interval '1 hour'", 'deleted_at = now()', "created_at = created_at + interval '1 microsecond'"]) {
    await subscribePhone(db, elder, phone);
    await db.query(`update auth.users set ${change} where id = $1`, [elder.authUserId]);
    await deliverDue(db, midnight, send);
    await db.exec('update auth.users set banned_until = null, deleted_at = null');
    assert.equal(await hasPhone(db, elder, phone), false);
  }
  assert.equal(sent, 0);
});

test('舊帳號延遲的註冊請求不會覆寫同 UUID 重建後的新訂閱', async (t) => {
  const db = await fixture(t);
  const updated = { ...phone, keys: { ...phone.keys, auth: 'new' } };
  let first = true;
  const authDb: Pick<Db, 'query'> = {
    async query<T>() {
      if (!first) return [{ id: elder.authUserId, created_us: '2' }] as T[];
      first = false;
      await subscribePhone(db, elder, updated, authDb);
      return [{ id: elder.authUserId, created_us: '1' }] as T[];
    },
  };
  await assert.rejects(subscribePhone(db, elder, phone, authDb), { status: 403 });
  assert.equal(await hasPhone(db, elder, updated, authDb), true);
});

test('排程查核後才被停權，送出前會再驗一次', async (t) => {
  const db = await fixture(t);
  await subscribePhone(db, elder, phone);
  await saveReminders(db, elder, [{ kind: 'water', time: '00:00' }]);
  const authDb: Pick<Db, 'query'> = {
    async query<T>(sql: string, params?: readonly unknown[]) {
      const snapshot = await db.query<T>(sql, params);
      await db.exec("update auth.users set banned_until = now() + interval '1 hour'");
      return snapshot;
    },
  };
  let sent = 0;
  await deliverDue(db, midnight, async () => { sent++; }, authDb);
  assert.equal(sent, 0);
});

test('送達後回寫失敗，重試使用同一個事件識別碼，隔日有新的識別碼', async (t) => {
  const db = await fixture(t);
  await saveReminders(db, elder, [{ kind: 'medication', time: '00:00' }]);
  await subscribePhone(db, elder, phone);
  const faulty: Db = { ...db, query(sql, params) {
    if (sql.includes('set retry_at = null')) throw new Error('lost acknowledgement');
    return db.query(sql, params);
  } };
  const ids: (string | undefined)[] = [];
  const send = async (_phone: PhoneSubscription, _kind: string, id?: string) => { ids.push(id); };
  await assert.rejects(deliverDue(faulty, midnight, send), /lost acknowledgement/);
  await deliverDue(db, midnight + minute, send);
  await deliverDue(db, midnight + 24 * 60 * minute, send);
  assert.equal(ids.length, 3);
  assert.match(ids[0] ?? '', /^[a-f0-9]{32}$/);
  assert.equal(ids[0], ids[1]);
  assert.notEqual(ids[0], ids[2]);
});

test('並行訂閱最多五台，允許更新，測試推播跨裝置限速，排程分批發送', async (t) => {
  const db = await fixture(t);
  const devices = Array.from({ length: 8 }, (_, i) => ({ ...phone, endpoint: phone.endpoint + i }));
  const results = await Promise.allSettled(devices.map((device) => subscribePhone(db, elder, device)));
  const registered = devices.filter((_, i) => results[i].status === 'fulfilled');
  assert.equal(registered.length, 5);
  for (const result of results) if (result.status === 'rejected') assert.equal(result.reason.status, 429);
  await subscribePhone(db, elder, registered[0]);
  let sent = 0;
  const send = async () => { sent++; };
  const tests = await Promise.allSettled(registered.map((p) => testPhone(db, elder, p.endpoint, send, midnight)));
  assert.equal(tests.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(sent, 1);
  await assert.rejects(testPhone(db, elder, registered[0].endpoint, send, midnight + 29_999), { status: 429 });
  await testPhone(db, elder, registered[0].endpoint, send, midnight + 30_000);
  await saveReminders(db, elder, [{ kind: 'water', time: '00:00' }, { kind: 'exercise', time: '00:00' }]);
  let active = 0, peak = 0;
  await deliverDue(db, midnight, async () => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    sent++;
  });
  assert.ok(peak <= 5);
  assert.equal(sent, 12);
});

test('提醒依帳號保存，全部關閉後重讀仍是空清單，其他帳號無法接管、測試或取消已訂閱的手機', async (t) => {
  const db = await fixture(t);
  await db.exec("update profiles set role = 'elder' where id = 'family'");
  assert.deepEqual(await readReminders(db, elder), defaultReminders);
  await saveReminders(db, elder, []);
  assert.deepEqual(await readReminders(db, elder), []);
  assert.deepEqual(await readReminders(db, other), defaultReminders);
  await subscribePhone(db, elder, phone);
  const updated = { ...phone, keys: { ...phone.keys, auth: 'changed' } };
  await subscribePhone(db, elder, updated);
  await assert.rejects(subscribePhone(db, other, phone), { status: 409 });
  assert.equal(await hasPhone(db, elder, updated), true);
  assert.equal(await hasPhone(db, other, phone), false);
  await unsubscribePhone(db, other, phone.endpoint);
  const delivered: PhoneSubscription[] = [];
  const send = async (target: PhoneSubscription) => { delivered.push(target); };
  await assert.rejects(testPhone(db, other, phone.endpoint, send), { status: 404 });
  await testPhone(db, elder, phone.endpoint, send);
  assert.deepEqual(delivered, [updated]);
  await unsubscribePhone(db, elder, phone.endpoint);
  await assert.rejects(testPhone(db, elder, phone.endpoint, send), { status: 404 });
});

test('以臺灣時區排程，同分鐘並行只推一次，隔天重新提醒，每台手機各自收取', async (t) => {
  const db = await fixture(t);
  await saveReminders(db, elder, [{ kind: 'water', time: '00:00' }, { kind: 'exercise', time: '00:00' }]);
  await subscribePhone(db, elder, phone);
  await subscribePhone(db, elder, { ...phone, endpoint: phone.endpoint + 'b' });
  const received: string[] = [];
  const tick = (time: number) => deliverDue(db, time, async (device, kind) => { received.push(device.endpoint + kind); });
  await tick(midnight - 1);
  assert.equal(received.length, 0);
  await Promise.all([tick(midnight), tick(midnight)]);
  await tick(midnight + minute - 1);
  const expected = ['water', 'exercise', 'bwater', 'bexercise'].map((suffix) => phone.endpoint + suffix);
  assert.deepEqual(received.sort(), expected.sort());
  await tick(midnight + 24 * 60 * minute);
  assert.equal(received.length, 8);
});

test('推播暫時失敗只重試兩次，取消提醒後停止重試，逾期訂閱自動移除', async (t) => {
  const db = await fixture(t);
  await subscribePhone(db, elder, phone);
  await saveReminders(db, elder, [{ kind: 'medication', time: '00:00' }]);
  let attempts = 0;
  const fail = async () => { attempts++; throw new Error('network'); };
  for (const minutes of [0, 0.5, 1, 2, 3, 4]) await deliverDue(db, midnight + minutes * minute, fail);
  assert.equal(attempts, 3);
  await saveReminders(db, elder, [{ kind: 'water', time: '00:05' }], [{ kind: 'medication', time: '00:00' }]);
  await deliverDue(db, midnight + 5 * minute, fail);
  await saveReminders(db, elder, [], [{ kind: 'water', time: '00:05' }]);
  await deliverDue(db, midnight + 6 * minute, fail);
  assert.equal(attempts, 4);
  for (const statusCode of [404, 410]) {
    await subscribePhone(db, elder, phone);
    const expired = async () => { throw Object.assign(new Error('expired'), { statusCode }); };
    await assert.rejects(testPhone(db, elder, phone.endpoint, expired, midnight + statusCode * minute), { status: 410 });
    await assert.rejects(testPhone(db, elder, phone.endpoint, fail), { status: 404 });
  }
});

test('舊推播才收到失效回應時，保留同一手機重新註冊的新訂閱', async (t) => {
  const db = await fixture(t);
  await subscribePhone(db, elder, phone);
  await saveReminders(db, elder, [{ kind: 'water', time: '00:00' }]);
  await deliverDue(db, midnight, async () => {
    await unsubscribePhone(db, elder, phone.endpoint);
    await subscribePhone(db, elder, phone);
    throw Object.assign(new Error('expired'), { statusCode: 410 });
  });
  assert.equal(await hasPhone(db, elder, phone), true);
});
