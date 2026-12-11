import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { AuthorizedSnapshot, ClinicalAgentResult, ClinicalBrief } from '../shared/access.js';
import type { Role } from '../shared/demo.js';
import { demoProfiles } from './access.js';
import { createApp } from './app.js';
import type { Authenticator } from './auth.js';
import { openTestDb } from './db/testing.js';
import { seedDemoCases } from './setup/seed.js';

function tokenOf(role: Role) {
  const profile = demoProfiles.find((item) => item.role === role);
  assert(profile);
  return `test:${profile.authUserId}`;
}

const authenticator: Authenticator = {
  async verify(token) {
    const userId = /^test:(.+)$/.exec(token)?.[1];
    return userId ? { userId } : null;
  },
};

async function startApp(t: TestContext) {
  const db = await openTestDb(t);
  await seedDemoCases(db, () => Date.now());
  return createApp({ db, authenticator });
}

async function getJson<T>(app: ReturnType<typeof createApp>, path: string, role: Role) {
  const response = await app.handle(new Request(`http://127.0.0.1:4173${path}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${tokenOf(role)}` },
  }));
  return { status: response.status, data: await response.json() as T };
}

async function postJson<T>(app: ReturnType<typeof createApp>, path: string, role: Role, body: unknown) {
  const response = await app.handle(new Request(`http://127.0.0.1:4173${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${tokenOf(role)}`,
    },
    body: JSON.stringify(body),
  }));
  return { status: response.status, data: await response.json() as T };
}

test('醫療專業資料 Agent 主動預審、覆核交棒與邊界護欄皆寫入 Agent 活動紀錄', async (t) => {
  const app = await startApp(t);

  const briefDenied = await getJson<{ error: string }>(app, '/api/clinical-brief?caseId=CP-003', 'elder');
  assert.equal(briefDenied.status, 403);

  const brief = await getJson<ClinicalBrief>(app, '/api/clinical-brief?caseId=CP-003', 'medical');
  assert.equal(brief.status, 200);
  assert.equal(brief.data.steps.length, 4);
  assert.ok(brief.data.highlights.length >= 1);
  assert.equal(brief.data.handoff.pendingReview, true);
  assert.match(brief.data.handoff.draftNote, /林阿姨/);

  const rerun = await postJson<ClinicalBrief>(app, '/api/clinical-brief/run?caseId=CP-003', 'medical', {});
  assert.equal(rerun.status, 200);
  assert.equal(rerun.data.steps.length, 4);

  const denied = await postJson<{ error: string }>(app, '/api/clinical-agent', 'elder', { action: 'summary' });
  assert.equal(denied.status, 403);

  const summary = await postJson<ClinicalAgentResult>(app, '/api/clinical-agent?caseId=CP-003', 'medical', { action: 'summary' });
  assert.equal(summary.status, 200);
  assert.equal(summary.data.action, 'summary');
  assert.match(summary.data.title, /林阿姨/);

  const blocked = await postJson<ClinicalAgentResult>(app, '/api/clinical-agent?caseId=CP-003', 'medical', { message: '幫我調高阻力並調整運動處方' });
  assert.equal(blocked.status, 200);
  assert.equal(blocked.data.blocked, true);
  assert.match(blocked.data.title, /醫療邊界護欄/);

  const demo = await getJson<AuthorizedSnapshot>(app, '/api/demo?caseId=CP-003', 'medical');
  assert.equal(demo.status, 200);
  assert.ok(demo.data.agentLog.some((entry) => entry.agent === 'medical' && entry.kind === 'agent' && entry.title.includes('回診預審')));
  assert.ok(demo.data.agentLog.some((entry) => entry.agent === 'medical' && entry.kind === 'rule' && entry.title.includes('安全護欄')));
});

test('醫療預審與安全查詢區分自述不適中止和心率超限中止', async (t) => {
  const app = await startApp(t);

  const fatigue = await getJson<ClinicalBrief>(app, '/api/clinical-brief?caseId=CP-009', 'medical');
  assert.equal(fatigue.status, 200);
  assert.equal(fatigue.data.highlights.some(({ id }) => id === 'hl-over'), false);
  const reported = fatigue.data.highlights.find(({ sessionId }) => sessionId === 'TSX-801');
  assert.match(reported?.title ?? '', /自述不適.*中止/);
  assert.match(reported?.detail ?? '', /我有點喘，先休息。/);
  assert.equal(fatigue.data.steps.find(({ id }) => id === 'risk')?.status, 'warn');

  const alerts = await postJson<ClinicalAgentResult>(app, '/api/clinical-agent?caseId=CP-009', 'medical', { action: 'alerts' });
  assert.equal(alerts.status, 200);
  assert.match(alerts.data.bullets[0], /共 0 場/);
  assert.doesNotMatch(alerts.data.bullets[0], /TSX-801|提前停止/);
  assert.ok(alerts.data.bullets.some((item) => /TSX-801.*自述不適/.test(item)));
  assert.equal(alerts.data.follow?.sessionId, 'TSX-801');

  const heartRate = await getJson<ClinicalBrief>(app, '/api/clinical-brief?caseId=CP-004', 'medical');
  assert.equal(heartRate.status, 200);
  const exceeded = heartRate.data.highlights.find(({ id }) => id === 'hl-over');
  assert.equal(exceeded?.sessionId, 'TSX-301');
  assert.match(exceeded?.title ?? '', /心率超過核定上限/);
});
