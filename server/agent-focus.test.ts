import assert from 'node:assert/strict';
import test from 'node:test';
import { availableAgentFocusTopics } from '../shared/agentFocus.js';
import { demoProfiles } from './access.js';
import { createApp } from './app.js';
import { openTestDb } from './db/testing.js';
import { seedDemoCases } from './setup/seed.js';

test('家屬的 Agent 重點依兩項授權各自開放', () => {
  assert.deepEqual(availableAgentFocusTopics('family', { exercise: true, care: false, versions: false }),
    ['latest-session', 'weekly-activity']);
  assert.deepEqual(availableAgentFocusTopics('family', { exercise: false, care: true, versions: false }),
    ['care-progress']);
  assert.deepEqual(availableAgentFocusTopics('family', { exercise: false, care: false, versions: false }), []);
});

test('Agent 重點只屬於設定的帳號和個案，依選擇順序回傳', async (t) => {
  const db = await openTestDb(t);
  const now = () => Date.parse('2026-12-12T02:00:00Z');
  await seedDemoCases(db, now);
  const app = await createApp({ db, now, authenticator: { verify: async (userId) => ({ userId }) } });
  const userId = (id: string) => demoProfiles.find((profile) => profile.id === id)!.authUserId;
  const call = async (id: string, caseId = 'CP-001', body?: unknown, authUserId = userId(id)) => {
    const response = await app.handle(new Request(`http://127.0.0.1/api/agent-focus?caseId=${caseId}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${authUserId}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
    return { status: response.status, value: await response.json() };
  };

  const empty = { status: 200, value: { topics: null } };
  assert.deepEqual(await call('coach'), empty);
  assert.deepEqual(await call('coach', 'CP-001', { topics: ['exercise-plan', 'latest-session'] }), {
    status: 200, value: { topics: ['exercise-plan', 'latest-session'] },
  });
  assert.deepEqual(await call('coach', 'CP-001'), {
    status: 200, value: { topics: ['exercise-plan', 'latest-session'] },
  });
  assert.deepEqual(await call('coach', 'CP-002'), empty);
  assert.deepEqual(await call('care'), empty);
  assert.equal((await call('family', 'CP-002')).status, 403);
  assert.equal((await call('family', 'CP-001', { topics: ['care-progress', 'latest-session'] })).status, 200);
  await db.query(`update access_links set scopes = array_remove(scopes, 'care-status')
    where case_id = 'CP-001' and account_id = 'family'`);
  assert.deepEqual(await call('family'), { status: 200, value: { topics: ['latest-session'] } });
  assert.equal((await call('family', 'CP-001', { topics: ['care-progress'] })).status, 400);
  assert.equal((await call('coach', 'CP-001', { topics: ['version-history'] })).status, 400);
  assert.equal((await call('coach', 'CP-001', { topics: ['exercise-plan', 'exercise-plan'] })).status, 400);
  assert.equal((await call('coach', 'CP-001', { topics: [], accountId: 'care' })).status, 400);
  assert.deepEqual(await call('coach', 'CP-001', { topics: null }), empty);
  assert.deepEqual(await call('coach'), empty);

  await call('coach', 'CP-001', { topics: ['exercise-plan'] });
  const newId = '00000000-0000-4000-8000-000000008888';
  await db.query("update profiles set auth_user_id = $1::uuid where id = 'coach'", [newId]);
  assert.deepEqual(await call('coach', 'CP-001', undefined, newId), empty);
  assert.equal((await call('coach')).status, 401);
  await db.query("update profiles set auth_user_id = $1::uuid where id = 'coach'", [userId('coach')]);
  assert.deepEqual(await call('coach'), empty);

  await call('coach', 'CP-001', { topics: ['exercise-plan'] });
  await db.query("update access_links set revoked_at = $1 where case_id = 'CP-001' and account_id = 'coach'",
    [new Date(now()).toISOString()]);
  assert.equal((await call('coach')).status, 403);
  assert.equal((await call('coach', 'CP-001', { topics: ['latest-session'] })).status, 403);
});
