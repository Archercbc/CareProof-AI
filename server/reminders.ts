import { defaultReminders, type PhoneSubscription, type Reminder } from '../shared/reminders.js';
import type { Db } from './db/db.js';
import { DemoError } from './demo.js';

export type PushSender = (phone: PhoneSubscription, kind: Reminder['kind'] | 'test') => Promise<void>;
type StoredPhone = PhoneSubscription & { phone_id: number };

export async function readReminders(db: Db, accountId: string): Promise<Reminder[]> {
  const [settings] = await db.query<{ reminders: Reminder[] }>(
    'select reminders from careproof_notify.settings where account_id = $1', [accountId]);
  return settings?.reminders ?? defaultReminders;
}

export async function saveReminders(db: Db, accountId: string, reminders: Reminder[], previous = defaultReminders) {
  // 比對與寫入要在同一句 SQL 內完成，避免另一台裝置同時更新時遺失提醒。
  const updated = await db.query(
    `insert into careproof_notify.settings as s (account_id, reminders) values ($1, $2)
     on conflict (account_id) do update set reminders = excluded.reminders
     where s.reminders = $3::jsonb returning account_id`,
    [accountId, JSON.stringify(reminders), JSON.stringify(previous)],
  );
  if (!updated.length) throw new DemoError(409, '另一台裝置已更新提醒。請按取消，確認最新時間後再修改。');
}

export async function subscribePhone(db: Db, accountId: string, phone: PhoneSubscription) {
  const rows = await db.query(
    `insert into careproof_notify.phones as p (account_id, endpoint, keys) values ($1, $2, $3)
     on conflict (endpoint) do update set keys = excluded.keys
     where p.account_id = excluded.account_id returning id`,
    [accountId, phone.endpoint, JSON.stringify(phone.keys)],
  );
  if (!rows.length) throw new DemoError(409, '這個裝置已綁定其他帳號，請先用原帳號關閉通知。');
}

export async function unsubscribePhone(db: Db, accountId: string, endpoint: string) {
  await db.query('delete from careproof_notify.phones where account_id = $1 and endpoint = $2', [accountId, endpoint]);
}

async function lookupPhone(db: Db, accountId: string, endpoint: string) {
  const [phone] = await db.query<StoredPhone>(
    'select id as phone_id, endpoint, keys from careproof_notify.phones where account_id = $1 and endpoint = $2', [accountId, endpoint]);
  return phone;
}

export async function hasPhone(db: Db, accountId: string, endpoint: string) {
  return Boolean(await lookupPhone(db, accountId, endpoint));
}

async function sendToPhone(db: Db, phone: StoredPhone, kind: Reminder['kind'] | 'test', send: PushSender) {
  const { endpoint, keys } = phone;
  try {
    await send({ endpoint, keys }, kind);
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

export async function testPhone(db: Db, accountId: string, endpoint: string, send: PushSender) {
  const phone = await lookupPhone(db, accountId, endpoint);
  if (!phone) throw new DemoError(404, '請先在這台裝置開啟通知。');
  await sendToPhone(db, phone, 'test', send);
}

const minute = 60_000;
const taipeiClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

type Delivery = StoredPhone & { kind: Reminder['kind']; due_at: number };

export async function deliverDue(db: Db, now: number, send: PushSender) {
  const due = Math.floor(now / minute) * minute;
  const defaults = JSON.stringify(defaultReminders);
  await db.query('delete from careproof_notify.deliveries where due_at < $1', [due - 3 * minute]);
  await db.query(
    `insert into careproof_notify.deliveries (phone_id, kind, local_time, due_at, retry_at)
     select p.id, r.kind, r.time, $1, $1
     from careproof_notify.phones p
     join profiles a on a.id = p.account_id and a.role = 'elder'
     left join careproof_notify.settings s on s.account_id = p.account_id
     cross join lateral jsonb_to_recordset(coalesce(s.reminders, $2::jsonb)) as r(kind text, time text)
     where r.time = $3 on conflict do nothing`,
    [due, defaults, taipeiClock.format(now)],
  );

  // 先用單句 UPDATE 認領，再送出。多個行程同時輪詢只會有一方取得這筆工作。
  // 每分鐘最多嘗試一次，第三次後停止；重試前再次核對帳號和最新設定。
  const deliveries = await db.query<Delivery>(
    `update careproof_notify.deliveries d set attempts = d.attempts + 1, retry_at = $2
     from careproof_notify.phones p
     join profiles a on a.id = p.account_id and a.role = 'elder'
     left join careproof_notify.settings s on s.account_id = p.account_id
     where d.phone_id = p.id and d.retry_at <= $1 and d.attempts < 3
       and coalesce(s.reminders, $3::jsonb) @> jsonb_build_array(jsonb_build_object('kind', d.kind, 'time', d.local_time))
     returning d.phone_id, d.kind, d.due_at, p.endpoint, p.keys`,
    [now, now + minute, defaults],
  );
  await Promise.all(deliveries.map(async (delivery) => {
    try {
      await sendToPhone(db, delivery, delivery.kind, send);
    } catch (error) {
      if (error instanceof DemoError) return;
      throw error;
    }
    await db.query(
      'update careproof_notify.deliveries set retry_at = null where phone_id = $1 and kind = $2 and due_at = $3',
      [delivery.phone_id, delivery.kind, delivery.due_at],
    );
  }));
}
