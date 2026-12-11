import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { openPglite } from './db/db.js';
import { readPushUsers } from './push-auth.js';

test('查詢推播資格時只回傳指定且有效的帳號，建立時間保留微秒以區分同 UUID 重建', async (t) => {
  const db = await openPglite();
  t.after(() => db.close());
  await db.exec(`create schema auth;
    create table auth.users (
      id uuid primary key, created_at timestamptz, banned_until timestamptz, deleted_at timestamptz
    )`);
  const [active, expired, banned, deleted, undated, other] = Array.from({ length: 6 }, () => randomUUID());
  await db.query(`insert into auth.users (id, created_at, banned_until, deleted_at) values
    ($1, '2024-01-01 00:00:00.123456+00', null, null),
    ($2, '2024-01-01 08:00:00.123457+08', now() - interval '1 hour', null),
    ($3, now(), now() + interval '1 hour', null),
    ($4, now(), null, now()),
    ($5, null, null, null),
    ($6, now(), null, null)`, [active, expired, banned, deleted, undated, other]);
  const users = await readPushUsers(db, [active, expired, banned, deleted, undated, randomUUID()]);
  assert.deepEqual(users, new Map([[active, '1704067200123456'], [expired, '1704067200123457']]));
  await db.query('delete from auth.users where id = $1', [active]);
  assert.equal((await readPushUsers(db, [active])).size, 0);
  await db.query("insert into auth.users (id, created_at) values ($1, '2024-01-01 00:00:00.123457+00')", [active]);
  assert.equal((await readPushUsers(db, [active])).get(active), '1704067200123457');
  assert.deepEqual(await readPushUsers(db, []), new Map());
});

test('空名單也要確認能查詢 Auth，無法驗證時回報錯誤', async (t) => {
  const db = await openPglite();
  t.after(() => db.close());
  await assert.rejects(readPushUsers(db, []), { code: '42P01' });
});
