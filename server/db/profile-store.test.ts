import assert from 'node:assert/strict';
import test from 'node:test';
import type { Link } from '../../shared/access.js';
import { initialState } from '../demo.js';
import type { StoredInvite } from './access-store.js';
import { insertInvite, insertLink } from './access-store.js';
import { ensureCase } from './cases.js';
import type { Db } from './db.js';
import { seedDemo } from './demo-store.js';
import { findProfileByAuthUser, listProfiles, seedProfiles, type Profile } from './profile-store.js';
import { addReview } from './review-store.js';
import { openTestDb } from './testing.js';

const caseId = 'CP-001';
const createdAt = '2026-12-09T08:00:00.000Z';

const profile = (id: string, n: number): Profile => ({
  id,
  authUserId: `00000000-0000-4000-8000-00000000000${n}`,
  username: id,
  name: `名字${id}`,
  role: id === 'owner' ? 'elder' : 'family',
  organization: null,
  scopes: id === 'owner' ? [] : ['exercise-summary', 'care-status'],
});
const profiles = [profile('owner', 1), profile('a', 2), profile('b', 3), profile('c', 4), profile('d', 5)];

const link = (accountId: string): Link => ({
  id: 'l-' + accountId, account: profile(accountId, 9), caseId, scopes: ['exercise-summary'], grantedAt: createdAt,
  expiresAt: '2027-01-08T08:00:00.000Z', notifications: false, status: 'active', revokedAt: null,
});

const invite = (accountId: string): StoredInvite => ({
  id: 'i-' + accountId, account: profile(accountId, 9), caseId, days: 7, issuedAt: createdAt,
  expiresAt: '2026-12-09T08:15:00.000Z', status: 'pending', codeDigest: 'digest-' + accountId,
});

const review = (authorId: string) => ({
  id: 'r-' + authorId, versionId: 'v1', author: { id: authorId, name: '某人', organization: null },
  recordedAt: createdAt, note: '已查閱',
});

test('seedProfiles：種子冪等，第二次寫 0 筆，既有列不會被蓋回去', async (t) => {
  const db = await openTestDb(t);
  assert.equal(await seedProfiles(db, profiles), 5);
  assert.equal(await seedProfiles(db, profiles), 0);
  assert.deepEqual(await listProfiles(db), profiles);
  await db.query(`update profiles set name = '被改過' where id = 'a'`);
  assert.equal(await seedProfiles(db, profiles), 0);
  assert.equal((await listProfiles(db)).find(({ id }) => id === 'a')?.name, '被改過');
  assert.equal((await listProfiles(db)).length, 5);
});

test('listProfiles 依寫入順序（seq）排列，個案本人的 scopes 是空陣列', async (t) => {
  const db = await openTestDb(t);
  await seedProfiles(db, [...profiles].reverse());
  const listed = await listProfiles(db);
  assert.deepEqual(listed.map(({ id }) => id), ['d', 'c', 'b', 'a', 'owner']);
  assert.deepEqual(listed.at(-1)?.scopes, []);
});

test('findProfileByAuthUser：大小寫都找得到，對不到或不是 uuid 格式都回 null', async (t) => {
  const db = await openTestDb(t);
  await seedProfiles(db, profiles);
  const second = '00000000-0000-4000-8000-000000000002';
  assert.equal((await findProfileByAuthUser(db, second))?.id, 'a');
  assert.equal((await findProfileByAuthUser(db, second.toUpperCase()))?.id, 'a');
  assert.equal(await findProfileByAuthUser(db, '00000000-0000-4000-8000-0000000000ff'), null);
  assert.equal(await findProfileByAuthUser(db, 'not-a-uuid'), null);
  assert.equal(await findProfileByAuthUser(db, ''), null);
  assert.equal(await findProfileByAuthUser(db, `${second}' or true --`), null);
});

test('唯一鍵：同一個 auth 使用者不能對到兩個帳號，帳號名稱也不能重複', async (t) => {
  const db = await openTestDb(t);
  await seedProfiles(db, profiles);
  // 只有 auth_user_id 相同
  await assert.rejects(seedProfiles(db, [{ ...profile('e', 6), authUserId: profiles[1].authUserId }]), /auth_user_id/);
  // 只有 username 相同
  await assert.rejects(seedProfiles(db, [{ ...profile('e', 6), username: 'a' }]), /username/);
  // 對照：兩者都不同的寫得進去
  assert.equal(await seedProfiles(db, [profile('e', 6)]), 1);
});

test('外鍵：連結、邀請、具名紀錄都不能指向不存在的帳號', async (t) => {
  const db = await openTestDb(t);
  await seedDemo(db, caseId, createdAt, initialState);
  await seedProfiles(db, profiles);
  await db.transaction((tx) => ensureCase(tx, caseId, createdAt));
  const write = <T>(fn: (tx: Db) => Promise<T>) => db.transaction(fn);

  await assert.rejects(write((tx) => insertLink(tx, caseId, link('ghost'))), /access_links_account_fk/);
  await assert.rejects(write((tx) => insertInvite(tx, caseId, invite('ghost'))), /access_invitations_account_fk/);
  await assert.rejects(write((tx) => addReview(tx, caseId, review('ghost'))), /reviews_author_fk/);

  // 對照：帳號存在就寫得進去
  await write((tx) => insertLink(tx, caseId, link('a')));
  await write((tx) => insertInvite(tx, caseId, invite('a')));
  assert.equal(await write((tx) => addReview(tx, caseId, review('a'))), true);
});
