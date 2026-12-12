import assert from 'node:assert/strict';
import test from 'node:test';
import type { DirectoryAccount, Link } from '../../shared/access.js';
import { demoProfiles } from '../access.js';
import { initialState } from '../demo.js';
import {
  insertInvite, insertLink, listInvites, listLinks, seedAccess, setLinkNotifications, setLinkRevoked, setLinkScopes,
  type StoredInvite,
} from './access-store.js';
import { ensureCase } from './cases.js';
import type { Db } from './db.js';
import { seedDemo } from './demo-store.js';
import { migrate } from './migrate.js';
import { seedProfiles } from './profile-store.js';
import { addReview, listReviews } from './review-store.js';
import { openTestDb } from './testing.js';

const caseId = 'CP-001';
const createdAt = '2026-12-09T08:00:00.000Z';

const account = (id: string): DirectoryAccount => ({
  id, username: id, name: id, role: 'family', organization: null, scopes: ['exercise-summary'],
});
const accounts = ['family', 'care', 'coach'].map(account);
const resolve = (id: string) => accounts.find((item) => item.id === id);

const link = (id: string, accountId: string): Link => ({
  id, account: account(accountId), caseId, scopes: ['exercise-summary'], grantedAt: createdAt,
  expiresAt: '2027-01-08T08:00:00.000Z', notifications: false, status: 'active', revokedAt: null,
});

const invite = (id: string, digest: string, days: 7 | 30 | 90 = 7): StoredInvite => ({
  id, account: account('family'), caseId, days, issuedAt: createdAt, expiresAt: '2026-12-09T08:15:00.000Z',
  status: 'pending', codeDigest: digest,
});

const review = (id: string, versionId = 'v1', note = '已查閱') => ({
  id, versionId, author: { id: 'medical', name: '周映彤', organization: '中心' }, recordedAt: createdAt, note,
});

async function seeded(t: Parameters<typeof openTestDb>[0]) {
  const db = await openTestDb(t);
  await seedProfiles(db, demoProfiles);
  await seedDemo(db, caseId, createdAt, initialState);
  return db;
}

const write = <T>(db: Db, fn: (tx: Db) => Promise<T>) => db.transaction(fn);

test('seedAccess：只種子一次，順序照陣列，seq 為長度到 1', async (t) => {
  const db = await seeded(t);
  const make = () => [link('a', 'family'), link('b', 'care'), link('c', 'coach')];
  assert.equal(await seedAccess(db, caseId, createdAt, make), true);
  assert.equal(await seedAccess(db, caseId, createdAt, make), false);
  assert.deepEqual((await listLinks(db, caseId, resolve)).map(({ id }) => id), ['a', 'b', 'c']);
  const seqs = await db.query<{ seq: number }>('select seq from access_links order by seq desc');
  assert.deepEqual(seqs.map(({ seq }) => seq), [3, 2, 1]);
});

test('insertLink 排在最前面，setLinkRevoked 只改那一列', async (t) => {
  const db = await seeded(t);
  await seedAccess(db, caseId, createdAt, () => [link('a', 'family')]);
  await write(db, (tx) => insertLink(tx, caseId, link('b', 'care')));
  await write(db, (tx) => setLinkRevoked(tx, caseId, 'b', '2026-12-10T00:00:00.000Z'));
  const links = await listLinks(db, caseId, resolve);
  assert.deepEqual(links.map(({ id, revokedAt }) => [id, revokedAt]), [['b', '2026-12-10T00:00:00.000Z'], ['a', null]]);
  assert.deepEqual(links[0].scopes, ['exercise-summary']);
});

test('換綁使連結識別碼失效後，舊識別碼的更新不能回報成功', async (t) => {
  const db = await seeded(t);
  const old = link('a', 'family');
  await seedAccess(db, caseId, createdAt, () => [old]);
  await db.exec("update profiles set role = 'care' where id = 'family'");
  assert.equal(await setLinkRevoked(db, caseId, old.id, createdAt), false);
  assert.equal(await setLinkNotifications(db, caseId, old.id, true), false);
  assert.equal(await setLinkScopes(db, caseId, old), false);
});

test('提醒授權升級只清除舊的提醒範圍，照護邀請表不開放給 Data API', async (t) => {
  const db = await seeded(t);
  await seedAccess(db, caseId, createdAt, () => [link('a', 'family')]);
  await db.exec(`update access_links set scopes = array_append(scopes, 'reminder-manage');
    update profiles set scopes = array_append(scopes, 'reminder-manage') where id = 'family';
    alter table access_invitations disable row level security;
    delete from supabase_migrations.schema_migrations where version = '20261211030000'`);
  await migrate(db);
  const [current] = await listLinks(db, caseId, resolve);
  assert.deepEqual(current.scopes, ['exercise-summary']);
  const [profile] = await db.query("select scopes from profiles where id = 'family'");
  assert.deepEqual(profile.scopes, ['exercise-summary', 'care-status']);
  const [table] = await db.query(`select relrowsecurity, (select count(*) from pg_policy where polrelid = pg_class.oid) as policies
    from pg_class where oid = 'public.access_invitations'::regclass`);
  assert.deepEqual(table, { relrowsecurity: true, policies: 0 });
  await db.exec("update access_links set scopes = array_append(scopes, 'reminder-manage')");
  assert.deepEqual(await migrate(db), []);
  assert.deepEqual((await listLinks(db, caseId, resolve))[0].scopes, ['exercise-summary', 'reminder-manage']);
});

test('唯一鍵與檢查：access_invitations', async (t) => {
  const db = await seeded(t);
  await seedAccess(db, caseId, createdAt, () => []);
  await write(db, (tx) => insertInvite(tx, caseId, invite('i1', 'digest-1')));
  // code_digest 全域唯一：只有 digest 相同
  await assert.rejects(write(db, (tx) => insertInvite(tx, caseId, invite('i2', 'digest-1'))));
  // 另一個個案用同一個 code_digest 也被拒絕：唯一性是全域的。對照：不同 digest 在另一個個案寫得進去
  await write(db, (tx) => ensureCase(tx, 'CP-002', createdAt));
  await write(db, (tx) => insertInvite(tx, 'CP-002', { ...invite('i5', 'digest-5'), caseId: 'CP-002' }));
  await assert.rejects(write(db, (tx) => insertInvite(tx, 'CP-002', { ...invite('i6', 'digest-1'), caseId: 'CP-002' })));
  await write(db, (tx) => tx.query('delete from access_invitations where id = $1', ['i5']));
  // days 檢查：只有 days 不合法
  await assert.rejects(db.query('update access_invitations set days = 5 where id = $1', ['i1']));
  // 對照：合法的可寫，而且新的在前
  await write(db, (tx) => insertInvite(tx, caseId, invite('i4', 'digest-4', 30)));
  assert.deepEqual((await listInvites(db, caseId, resolve)).map(({ id }) => id), ['i4', 'i1']);
});

test('唯一鍵與檢查：reviews', async (t) => {
  const db = await seeded(t);
  assert.equal(await addReview(db, caseId, review('r1')), true);
  // 外鍵：版本不存在
  await assert.rejects(addReview(db, caseId, review('r2', 'v99')));
  // 去重：同版本、同作者、同內容回傳 false，不新增
  assert.equal(await addReview(db, caseId, review('r3')), false);
  assert.equal(await addReview(db, caseId, review('r4', 'v1', '另一段內容')), true);
  assert.deepEqual((await listReviews(db, caseId)).map(({ id }) => id), ['r4', 'r1']);

  // C10：覆核支援讀寫 versionDigest / sessionCount / medLogCount
  assert.equal(await addReview(db, caseId, {
    ...review('r5', 'v1', '附帶快照覆核'),
    versionDigest: 'digest-abc123456789',
    sessionCount: 24,
    medLogCount: 14,
  }), true);
  const [latest] = await listReviews(db, caseId);
  assert.equal(latest.id, 'r5');
  assert.equal(latest.versionDigest, 'digest-abc123456789');
  assert.equal(latest.sessionCount, 24);
  assert.equal(latest.medLogCount, 14);
});
