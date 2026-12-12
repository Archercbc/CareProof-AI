import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { demoProfiles } from './access.js';
import { createApp } from './app.js';
import { openTestDb, seedPushUsers } from './db/testing.js';
import { seedDemoCases } from './setup/seed.js';

async function workspace(t: TestContext) {
  const db = await openTestDb(t);
  const now = () => Date.parse('2026-12-12T08:00:00+08:00');
  await seedDemoCases(db, now);
  await seedPushUsers(db);
  const app = await createApp({
    db, now, authenticator: {
      async verify(token) {
        const profile = demoProfiles.find(({ id }) => id === token);
        return profile ? { userId: profile.authUserId } : null;
      },
    },
  });
  async function call(path: string, accountId: string, body?: unknown) {
    const response = await app.handle(new Request(`http://127.0.0.1/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${accountId}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    return { status: response.status, data: await response.json() };
  }
  return { call };
}

test('只有有個案授權的專業人員可以設定規則，只有長輩本人能讀取收件匣', async (t) => {
  const { call } = await workspace(t);
  const path = '/exercise-encouragement';
  const rule = { enabled: true, minWeeklySessions: 3, maxWeeklyMinutes: 100 };

  assert.equal((await call(path, 'family')).status, 403);
  assert.equal((await call(path, 'elder', rule)).status, 403);
  assert.equal((await call(path + '?caseId=CP-001', 'coach-b')).status, 403);
  assert.equal((await call(path, 'care', { ...rule, minWeeklySessions: '3' })).status, 400);
  const saved = await call(path, 'coach', rule);
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.rule, rule);
  assert.deepEqual((await call(path, 'medical')).data.rule, rule);
  assert.equal((await call(path + '?caseId=CP-002', 'coach')).data.rule, null);

  assert.equal((await call(path + '/inbox', 'coach')).status, 403);
  assert.equal((await call(path + '/inbox?caseId=CP-002', 'elder')).status, 403);
  assert.deepEqual(await call(path + '/inbox', 'elder'), { status: 200, data: { events: [] } });
});

test('居服交班報告具名、依個案隔離且重送只存一次', async (t) => {
  const { call } = await workspace(t);
  const path = '/care-handoffs?caseId=CP-009';
  const draft = { requestId: randomUUID(), note: 'TSX-801 長輩自述喘，回訪待確認。' };

  assert.equal((await call(path, 'coach', draft)).status, 403);
  assert.equal((await call(path, 'family')).status, 403);
  assert.equal((await call(path, 'care', { ...draft, note: '   ' })).status, 400);
  const saved = await call(path, 'care', draft);
  assert.equal(saved.status, 200);
  assert.equal(saved.data.report.note, draft.note);
  assert.equal(saved.data.report.authorName, '林怡君');
  assert.deepEqual(await call(path, 'care', draft), saved);
  assert.equal((await call(path, 'care')).data.reports.length, 1);
  assert.deepEqual((await call('/care-handoffs?caseId=CP-001', 'care')).data.reports, []);
});

test('讀寫 Agent 顯示偏好須登入並具有效個案授權', async (t) => {
  const { call } = await workspace(t);
  assert.equal((await call('/agent-focus', 'unknown')).status, 401);
  assert.equal((await call('/agent-focus?caseId=CP-002', 'family', { topics: null })).status, 403);
  assert.deepEqual(await call('/agent-focus', 'family'), { status: 200, data: { topics: null } });
});
