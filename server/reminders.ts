import { createHash } from 'node:crypto';
import { defaultReminders, type PhoneSubscription, type Reminder } from '../shared/reminders.js';
import type { Db } from './db/db.js';
import { DemoError } from './demo.js';
import { readPushUsers } from './push-auth.js';

export type PushSender = (phone: PhoneSubscription, kind: Reminder['kind'] | 'test', eventId?: string) => Promise<void>;
type Owner = { id: string; authUserId: string };
type AuthDb = Pick<Db, 'query'>;
type StoredPhone = PhoneSubscription & { phone_id: number };
const phoneLimit = 5;
const denied = () => new DemoError(403, '帳號已變更或停用，請重新登入。');

async function lockOwner(tx: Db, owner: Owner) {
  const [row] = await tx.query(
    "select id from profiles where id = $1 and auth_user_id = $2 and role = 'elder' for update",
    [owner.id, owner.authUserId]);
  if (!row) throw denied();
}

async function generationOf(authDb: AuthDb, owner: Owner) {
  const users = await readPushUsers(authDb, [owner.authUserId]).catch(() => {
    throw new DemoError(503, '暫時無法確認推播帳號，請稍後再試。');
  });
  const generation = users.get(owner.authUserId);
  if (!generation) throw denied();
  return generation;
}

export async function readReminders(db: Db, owner: Owner): Promise<Reminder[]> {
  const [row] = await db.query<{ reminders: Reminder[] | null }>(
    `select s.reminders from profiles a left join careproof_notify.settings s on s.account_id = a.id
     where a.id = $1 and a.auth_user_id = $2 and a.role = 'elder'`, [owner.id, owner.authUserId]);
  if (!row) throw denied();
  return row.reminders ?? defaultReminders;
}

export async function saveReminders(db: Db, owner: Owner, reminders: Reminder[], previous = defaultReminders) {
  await db.transaction((tx) => saveRemindersIn(tx, owner, reminders, previous));
}

export async function saveRemindersIn(tx: Db, owner: Owner, reminders: Reminder[], previous: Reminder[]) {
  await lockOwner(tx, owner);
  // 比對與寫入要在同一句 SQL 內完成，避免家屬和長輩同時更新時互相覆蓋。
  const updated = await tx.query(
    `insert into careproof_notify.settings as s (account_id, reminders) values ($1, $2)
     on conflict (account_id) do update set reminders = excluded.reminders
     where s.reminders = $3::jsonb returning account_id`,
    [owner.id, JSON.stringify(reminders), JSON.stringify(previous)],
  );
  if (!updated.length) throw new DemoError(409, '另一台裝置已更新提醒。請按取消，確認最新時間後再修改。');
}

export async function subscribePhone(db: Db, owner: Owner, phone: PhoneSubscription, authDb: AuthDb = db) {
  const generation = await generationOf(authDb, owner);
  await db.transaction(async (tx) => {
    // 同一帳號的註冊依序檢查上限。重建帳號只能重新訂閱，不沿用舊佇列。
    await lockOwner(tx, owner);
    if (await generationOf(authDb === db ? tx : authDb, owner) !== generation) throw denied();
    await tx.query('delete from careproof_notify.phones where account_id = $1 and auth_created_us <> $2',
      [owner.id, generation]);
    const [count] = await tx.query<{ total: number }>(
      'select count(*) as total from careproof_notify.phones where account_id = $1 and endpoint <> $2',
      [owner.id, phone.endpoint]);
    if (count.total >= phoneLimit) throw new DemoError(429, '最多開啟五台裝置，請先關閉其他裝置的通知。');
    const rows = await tx.query(
      `insert into careproof_notify.phones as p (account_id, auth_user_id, auth_created_us, endpoint, keys)
       values ($1, $2, $3, $4, $5)
       on conflict (endpoint) do update set keys = excluded.keys
       where p.account_id = excluded.account_id and p.auth_user_id = excluded.auth_user_id returning id`,
      [owner.id, owner.authUserId, generation, phone.endpoint, JSON.stringify(phone.keys)]);
    if (!rows.length) throw new DemoError(409, '這個裝置已綁定其他帳號，請先用原帳號關閉通知。');
  });
}

export async function unsubscribePhone(db: Db, owner: Owner, endpoint: string) {
  await db.query('delete from careproof_notify.phones where account_id = $1 and auth_user_id = $2 and endpoint = $3',
    [owner.id, owner.authUserId, endpoint]);
}

async function lookupPhone(db: Db, owner: Owner, endpoint: string, generation: string) {
  const [phone] = await db.query<StoredPhone>(
    `select id as phone_id, endpoint, keys from careproof_notify.phones
     where account_id = $1 and auth_user_id = $2 and endpoint = $3 and auth_created_us = $4`,
    [owner.id, owner.authUserId, endpoint, generation]);
  return phone;
}

export async function hasPhone(db: Db, owner: Owner, phone: PhoneSubscription, authDb: AuthDb = db) {
  const stored = await lookupPhone(db, owner, phone.endpoint, await generationOf(authDb, owner));
  return stored?.keys.auth === phone.keys.auth && stored.keys.p256dh === phone.keys.p256dh;
}

async function sendToPhone(db: Db, phone: StoredPhone, kind: Reminder['kind'] | 'test', send: PushSender, eventId?: string) {
  const { endpoint, keys } = phone;
  try {
    await send({ endpoint, keys }, kind, eventId);
  } catch (error) {
    const status = error && typeof error === 'object' && 'statusCode' in error ? error.statusCode : undefined;
    if (status === 404 || status === 410) {
      // 傳送期間若裝置重新註冊，舊請求的失效回應不能刪除新金鑰。
      await db.query('delete from careproof_notify.phones where id = $1 and keys = $2', [phone.phone_id, JSON.stringify(keys)]);
      throw new DemoError(410, '這台裝置的訂閱已失效，請重新開啟通知。');
    }
    throw new DemoError(503, '推播服務暫時無法送出通知，請稍後再試。');
  }
}

export async function testPhone(db: Db, owner: Owner, endpoint: string, send: PushSender, now = Date.now(), authDb: AuthDb = db) {
  const generation = await generationOf(authDb, owner);
  const phone = await db.transaction(async (tx) => {
    await lockOwner(tx, owner);
    const current = await lookupPhone(tx, owner, endpoint, generation);
    if (!current) throw new DemoError(404, '請先在這台裝置開啟通知。');
    const allowed = await tx.query(
      `insert into careproof_notify.test_limits as l (account_id, next_at) values ($1, $2)
       on conflict (account_id) do update set next_at = excluded.next_at
       where l.next_at <= $3 returning account_id`, [owner.id, now + 30_000, now]);
    if (!allowed.length) throw new DemoError(429, '測試通知每 30 秒可傳送一次，請稍後再試。');
    return current;
  });
  await sendToPhone(db, phone, 'test', send);
}

const minute = 60_000;
const taipeiClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

type DeviceIdentity = { phone_id: number; auth_user_id: string; auth_created_us: string };
type Delivery = DeviceIdentity & { kind: Reminder['kind']; due_at: number };

async function eligibleDevices(db: Db, authDb: AuthDb, devices: DeviceIdentity[]) {
  if (!devices.length) return [];
  const users = await readPushUsers(authDb, [...new Set(devices.map((p) => p.auth_user_id))]);
  const valid: number[] = [];
  const expired: number[] = [];
  for (const p of devices) {
    const target = users.get(p.auth_user_id) === p.auth_created_us ? valid : expired;
    target.push(p.phone_id);
  }
  // 每次重綁都取得新的裝置 id，查核之前取出的舊 id 不會刪掉新訂閱。
  if (expired.length) await db.query('delete from careproof_notify.phones where id = any($1::bigint[])', [expired]);
  return valid;
}

export async function deliverDue(db: Db, now: number, send: PushSender, authDb: AuthDb = db) {
  const due = Math.floor(now / minute) * minute;
  const defaults = JSON.stringify(defaultReminders);
  const time = taipeiClock.format(now);
  await db.query('delete from careproof_notify.deliveries where due_at < $1', [due - 3 * minute]);
  // 查核中斷時不建立工作，避免恢復後補送停權期間的提醒。
  const candidates = await db.query<DeviceIdentity>(
    `select p.id as phone_id, p.auth_user_id, p.auth_created_us from careproof_notify.phones p
     left join careproof_notify.settings s on s.account_id = p.account_id
     where coalesce(s.reminders, $1::jsonb) @> jsonb_build_array(jsonb_build_object('time', $2::text))`,
    [defaults, time]);
  const eligible = await eligibleDevices(db, authDb, candidates);
  await db.query(
    `insert into careproof_notify.deliveries (phone_id, kind, local_time, due_at, retry_at)
     select p.id, r.kind, r.time, $1, $1
     from careproof_notify.phones p
     join profiles a on a.id = p.account_id and a.auth_user_id = p.auth_user_id and a.role = 'elder'
     left join careproof_notify.settings s on s.account_id = p.account_id
     cross join lateral jsonb_to_recordset(coalesce(s.reminders, $2::jsonb)) as r(kind text, time text)
     where r.time = $3 and p.id = any($4::bigint[]) on conflict do nothing`,
    [due, defaults, time, eligible],
  );

  // 每批最多五筆，最多三批。認領後才查 Auth，等待網路時不持有資料庫鎖。
  const batchSize = 5;
  for (let batch = 0; batch < 3; batch++) {
    const deliveries = await db.query<Delivery>(
      `with pending as (
         select phone_id, kind, due_at from careproof_notify.deliveries
         where retry_at <= $1 and attempts < 3 order by due_at, phone_id, kind
         limit $3 for update skip locked
       )
       update careproof_notify.deliveries d set attempts = attempts + 1, retry_at = $2
       from pending i join careproof_notify.phones p on p.id = i.phone_id
       where (d.phone_id, d.kind, d.due_at) = (i.phone_id, i.kind, i.due_at)
       returning d.phone_id, d.kind, d.due_at, p.auth_user_id, p.auth_created_us`,
      [now, now + minute, batchSize]);
    if (!deliveries.length) break;
    const active = await eligibleDevices(db, authDb, deliveries);
    await Promise.all(deliveries.map(async ({ phone_id, kind, due_at }) => {
      if (!active.includes(phone_id)) return;
      // 查詢 Auth 期間可能換綁、取消或改時間，送出前重新取得仍有效的裝置和設定。
      const [phone] = await db.query<StoredPhone>(
        `select d.phone_id, p.endpoint, p.keys from careproof_notify.deliveries d
         join careproof_notify.phones p on p.id = d.phone_id
         join profiles a on a.id = p.account_id and a.auth_user_id = p.auth_user_id and a.role = 'elder'
         left join careproof_notify.settings s on s.account_id = p.account_id
         where d.phone_id = $1 and d.kind = $2 and d.due_at = $3 and d.retry_at = $4
           and coalesce(s.reminders, $5::jsonb) @> jsonb_build_array(jsonb_build_object('kind', d.kind, 'time', d.local_time))`,
        [phone_id, kind, due_at, now + minute, defaults]);
      if (!phone) return;
      // 推播成功但回寫失敗時，重送須沿用相同的 Web Push topic 和通知 tag。
      const eventId = createHash('sha256').update(JSON.stringify([phone_id, kind, due_at])).digest('hex').slice(0, 32);
      try {
        await sendToPhone(db, phone, kind, send, eventId);
      } catch (error) {
        if (error instanceof DemoError) return;
        throw error;
      }
      await db.query(
        'update careproof_notify.deliveries set retry_at = null where phone_id = $1 and kind = $2 and due_at = $3',
        [phone_id, kind, due_at]);
    }));
    if (deliveries.length < batchSize) break;
  }
}
