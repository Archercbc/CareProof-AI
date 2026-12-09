import assert from 'node:assert/strict';
import test from 'node:test';
import type { DirectoryAccount, Link } from '../../shared/access.js';
import { demoProfiles } from '../access.js';
import { initialState } from '../demo.js';
import { insertInvite, insertLink, listInvites, listLinks, seedAccess, setLinkRevoked, type StoredInvite } from './access-store.js';
import { ensureCase } from './cases.js';
import type { Db } from './db.js';
import { seedDemo } from './demo-store.js';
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
});
