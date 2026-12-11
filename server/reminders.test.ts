import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { defaultReminders, type PhoneSubscription } from '../shared/reminders.js';
import { demoProfiles } from './access.js';
import { seedProfiles } from './db/profile-store.js';
import { openTestDb } from './db/testing.js';
import { deliverDue, hasPhone, readReminders, saveReminders, subscribePhone, testPhone, unsubscribePhone } from './reminders.js';

const phone: PhoneSubscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/device1',
  keys: { p256dh: 'public', auth: 'secret' },
};
const midnight = Date.parse('2026-12-11T00:00:00+08:00');
const minute = 60_000;

async function fixture(t: TestContext) {
  const db = await openTestDb(t);
  await seedProfiles(db, demoProfiles);
  return db;
}

test('提醒依帳號保存，全部關閉後重讀仍是空清單，其他帳號無法接管、測試或取消已訂閱的手機', async (t) => {
  const db = await fixture(t);
  assert.deepEqual(await readReminders(db, 'elder'), defaultReminders);
  await saveReminders(db, 'elder', []);
  assert.deepEqual(await readReminders(db, 'elder'), []);
  assert.deepEqual(await readReminders(db, 'family'), defaultReminders);
  await subscribePhone(db, 'elder', phone);
  const updated = { ...phone, keys: { ...phone.keys, auth: 'changed' } };
  await subscribePhone(db, 'elder', updated);
  await assert.rejects(subscribePhone(db, 'family', phone), { status: 409 });
  assert.equal(await hasPhone(db, 'elder', phone.endpoint), true);
  assert.equal(await hasPhone(db, 'family', phone.endpoint), false);
  await unsubscribePhone(db, 'family', phone.endpoint);
  const delivered: PhoneSubscription[] = [];
  const send = async (target: PhoneSubscription) => { delivered.push(target); };
  await assert.rejects(testPhone(db, 'family', phone.endpoint, send), { status: 404 });
  await testPhone(db, 'elder', phone.endpoint, send);
  assert.deepEqual(delivered, [updated]);
  await unsubscribePhone(db, 'elder', phone.endpoint);
  await assert.rejects(testPhone(db, 'elder', phone.endpoint, send), { status: 404 });
});

test('以臺灣時區排程，同分鐘並行只推一次，隔天重新提醒，每台手機各自收取', async (t) => {
  const db = await fixture(t);
  await saveReminders(db, 'elder', [{ kind: 'water', time: '00:00' }, { kind: 'exercise', time: '00:00' }]);
  await subscribePhone(db, 'elder', phone);
  await subscribePhone(db, 'elder', { ...phone, endpoint: phone.endpoint + 'b' });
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
  await subscribePhone(db, 'elder', phone);
  await saveReminders(db, 'elder', [{ kind: 'medication', time: '00:00' }]);
  let attempts = 0;
  const fail = async () => { attempts++; throw new Error('network'); };
  for (const minutes of [0, 0.5, 1, 2, 3, 4]) await deliverDue(db, midnight + minutes * minute, fail);
  assert.equal(attempts, 3);
  await saveReminders(db, 'elder', [{ kind: 'water', time: '00:05' }], [{ kind: 'medication', time: '00:00' }]);
  await deliverDue(db, midnight + 5 * minute, fail);
  await saveReminders(db, 'elder', [], [{ kind: 'water', time: '00:05' }]);
  await deliverDue(db, midnight + 6 * minute, fail);
  assert.equal(attempts, 4);
  for (const statusCode of [404, 410]) {
    await subscribePhone(db, 'elder', phone);
    const expired = async () => { throw Object.assign(new Error('expired'), { statusCode }); };
    await assert.rejects(testPhone(db, 'elder', phone.endpoint, expired), { status: 410 });
    await assert.rejects(testPhone(db, 'elder', phone.endpoint, fail), { status: 404 });
  }
});

test('舊推播才收到失效回應時，保留同一手機重新註冊的新訂閱', async (t) => {
  const db = await fixture(t);
  await subscribePhone(db, 'elder', phone);
  await saveReminders(db, 'elder', [{ kind: 'water', time: '00:00' }]);
  await deliverDue(db, midnight, async () => {
    await unsubscribePhone(db, 'elder', phone.endpoint);
    await subscribePhone(db, 'elder', phone);
    throw Object.assign(new Error('expired'), { statusCode: 410 });
  });
  assert.equal(await hasPhone(db, 'elder', phone.endpoint), true);
});
