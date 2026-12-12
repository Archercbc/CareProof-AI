import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { AuthorizedSnapshot, ClinicalAgentResult, ClinicalBrief } from '../shared/access.js';
import type { Role } from '../shared/demo.js';
import { demoProfiles } from './access.js';
import { createApp } from './app.js';
import type { Authenticator } from './auth.js';
import { openTestDb } from './db/testing.js';
import { seedDemoCases } from './setup/seed.js';
import { planSummary, selectPlanScopeSessions, summarizeSessionStats } from '../shared/sessionStats.js';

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
  assert.equal(brief.data.steps.length, 5);
  assert.equal(brief.data.steps.at(-1)?.id, 'step-medications');
  assert.ok(brief.data.highlights.length >= 1);
  assert.equal(brief.data.handoff.pendingReview, true);
  assert.match(brief.data.handoff.draftNote, /林阿姨/);

  const briefNoMed = await getJson<ClinicalBrief>(app, '/api/clinical-brief?caseId=CP-003&focus=sarcopenia,metabolic', 'medical');
  assert.equal(briefNoMed.status, 200);
  assert.equal(briefNoMed.data.steps.length, 4);
  assert.deepEqual(briefNoMed.data.focusApplied, ['sarcopenia', 'metabolic']);

  const invalidFocusQuery = await getJson<{ error: string }>(app, '/api/clinical-brief?caseId=CP-003&focus=bogus', 'medical');
  assert.equal(invalidFocusQuery.status, 400);
  const emptyFocusQuery = await getJson<{ error: string }>(app, '/api/clinical-brief?caseId=CP-003&focus=', 'medical');
  assert.equal(emptyFocusQuery.status, 400);

  const rerun = await postJson<ClinicalBrief>(app, '/api/clinical-brief/run?caseId=CP-003', 'medical', {});
  assert.equal(rerun.status, 200);
  assert.equal(rerun.data.steps.length, 5);

  const emptyFocusBody = await postJson<{ error: string }>(app, '/api/clinical-brief/run?caseId=CP-003', 'medical', { focus: [] });
  assert.equal(emptyFocusBody.status, 400);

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

test('臨床指標、用藥模組、權限白名單、遮罩視圖、POST /api/medication-logs 與防洩漏不變量', async (t) => {
  const db = await openTestDb(t);
  await seedDemoCases(db, () => Date.now());
  const app = await createApp({ db, authenticator });

  // 1. 權限白名單：family 與 coach 完全不可見用藥與服藥紀錄
  const familySnap = await getJson<AuthorizedSnapshot>(app, '/api/demo?caseId=CP-001', 'family');
  assert.equal(familySnap.status, 200);
  assert.equal(familySnap.data.medications, undefined);
  assert.equal(familySnap.data.medicationLogs, undefined);

  const coachSnap = await getJson<AuthorizedSnapshot>(app, '/api/demo?caseId=CP-001', 'coach');
  assert.equal(coachSnap.status, 200);
  assert.equal(coachSnap.data.medications, undefined);
  assert.equal(coachSnap.data.medicationLogs, undefined);

  // 2. care（含 care-workflow）看到照護版（prescribedBy === null）與完整服藥紀錄
  const careSnap = await getJson<AuthorizedSnapshot>(app, '/api/demo?caseId=CP-001', 'care');
  assert.equal(careSnap.status, 200);
  assert.equal(careSnap.data.medications?.length, 2);
  assert.equal(careSnap.data.medications?.[0].prescribedBy, null);
  assert.equal(careSnap.data.medicationLogs?.length, 14);

  // 3. medical 呼叫 indicators 與 medications，並確認 agentLog 不外洩藥名與漏服細節（C7）
  const indRes = await postJson<ClinicalAgentResult>(app, '/api/clinical-agent?caseId=CP-001', 'medical', {
    action: 'indicators',
  });
  assert.equal(indRes.status, 200);
  assert.equal(indRes.data.action, 'indicators');
  assert.equal(indRes.data.indicatorReport?.cards.length, 3);
  assert.ok(indRes.data.viewpoint);

  const medRes = await postJson<ClinicalAgentResult>(app, '/api/clinical-agent?caseId=CP-001', 'medical', {
    action: 'medications',
  });
  assert.equal(medRes.status, 200);
  assert.equal(medRes.data.action, 'medications');
  assert.equal(medRes.data.medicationContext?.adherence.adherenceRatePct, 92.9);

  const medAfterLog = await getJson<AuthorizedSnapshot>(app, '/api/demo?caseId=CP-001', 'medical');
  const medAgentEntry = medAfterLog.data.agentLog.find((entry) => entry.title.includes('現行用藥'));
  assert(medAgentEntry);
  assert.doesNotMatch(medAgentEntry.detail, /康肯|脈優|Bisoprolol|Amlodipine|漏服/);

  // 4. POST /api/medication-logs：非授權角色回 403、非法輸入回 400、合法寫入 200、重複時段回 409
  const deniedMed = await postJson<{ error: string }>(app, '/api/medication-logs?caseId=CP-001', 'medical', {
    medicationId: 'MED-01', date: '2026-11-20', scheduledTime: '08:00', status: 'taken',
  });
  assert.equal(deniedMed.status, 403);
  const deniedFamily = await postJson<{ error: string }>(app, '/api/medication-logs?caseId=CP-001', 'family', {
    medicationId: 'MED-01', date: '2026-11-20', scheduledTime: '08:00', status: 'taken',
  });
  assert.equal(deniedFamily.status, 403);

  const badDate = await postJson<{ error: string }>(app, '/api/medication-logs?caseId=CP-001', 'elder', {
    medicationId: 'MED-01', date: '2026-02-30', scheduledTime: '08:00', status: 'taken',
  });
  assert.equal(badDate.status, 400);
  const badClock = await postJson<{ error: string }>(app, '/api/medication-logs?caseId=CP-001', 'elder', {
    medicationId: 'MED-01', date: '2026-11-20', scheduledTime: '25:00', status: 'taken',
  });
  assert.equal(badClock.status, 400);
  const badNul = await postJson<{ error: string }>(app, '/api/medication-logs?caseId=CP-001', 'elder', {
    medicationId: 'MED-01', date: '2026-11-20', scheduledTime: '08:00', status: 'taken', note: 'abc\u0000def',
  });
  assert.equal(badNul.status, 400);

  const created = await postJson<AuthorizedSnapshot>(app, '/api/medication-logs?caseId=CP-001', 'care', {
    medicationId: 'MED-01',
    date: '2026-11-20',
    scheduledTime: '08:00',
    status: 'delayed',
    note: '秘密備註不應進時間軸',
  });
  assert.equal(created.status, 200);
  assert.equal(created.data.medicationLogs?.length, 15);
  assert.ok(created.data.medicationLogs?.some((l) => l.date === '2026-11-20' && l.status === 'delayed'));

  // 重複時段回 409
  const dup = await postJson<{ error: string }>(app, '/api/medication-logs?caseId=CP-001', 'care', {
    medicationId: 'MED-01',
    date: '2026-11-20',
    scheduledTime: '08:00',
    status: 'taken',
  });
  assert.equal(dup.status, 409);

  // timeline_events 不可洩漏藥名、劑量或使用者 note（C7）
  const timelineAfter = await getJson<AuthorizedSnapshot>(app, '/api/demo?caseId=CP-001', 'medical');
  const medTimeline = timelineAfter.data.timeline.find((e) => e.title === '已更新服藥狀態紀錄');
  assert(medTimeline);
  assert.doesNotMatch(medTimeline.detail, /康肯|Bisoprolol|2\.5|秘密備註/);

  // 既有 POST /api/verify 雙層存證雜湊不受用藥表影響
  const verifyRes = await postJson<{ sourceValid: boolean; versionValid: boolean }>(
    app,
    '/api/verify?caseId=CP-001',
    'medical',
    { role: 'medical', versionId: 'v1', mode: 'original' },
  );
  assert.equal(verifyRes.status, 200);
  assert.equal(verifyRes.data.sourceValid, true);
  assert.equal(verifyRes.data.versionValid, true);

  // 5. 僅具 exercise-summary（移除 exercise-detail）的 medical：拿到遮罩用藥且 logsAuthorized=false
  await db.query(
    `update access_links set scopes = $1 where case_id = 'CP-001' and account_id = 'medical'`,
    [['exercise-summary']],
  );
  const maskedDemo = await getJson<AuthorizedSnapshot>(app, '/api/demo?caseId=CP-001', 'medical');
  assert.equal(maskedDemo.status, 200);
  assert.equal(maskedDemo.data.medications?.[0].masked, true);
  assert.equal(maskedDemo.data.medications?.[0].genericName, null);
  assert.equal(maskedDemo.data.medications?.[0].dose, null);
  assert.deepEqual(maskedDemo.data.medications?.[0].scheduledTimes, []);
  assert.equal(maskedDemo.data.medicationLogs, undefined);

  const maskedBrief = await getJson<ClinicalBrief>(app, '/api/clinical-brief?caseId=CP-001', 'medical');
  assert.equal(maskedBrief.status, 200);
  assert.equal(maskedBrief.data.medicationContext?.logsAuthorized, false);
  assert.equal(maskedBrief.data.medicationContext?.adherence.adherenceRatePct, null);

  // 6. 移除 exercise-summary 後，GET /api/clinical-brief 回 403 且看不到用藥
  await db.query(
    `update access_links set scopes = $1 where case_id = 'CP-001' and account_id = 'medical'`,
    [['care-history']],
  );
  const noSummaryBrief = await getJson<{ error: string }>(app, '/api/clinical-brief?caseId=CP-001', 'medical');
  assert.equal(noSummaryBrief.status, 403);
  const noSummaryDemo = await getJson<AuthorizedSnapshot>(app, '/api/demo?caseId=CP-001', 'medical');
  assert.equal(noSummaryDemo.data.medications, undefined);
  assert.equal(noSummaryDemo.data.medicationLogs, undefined);
});

test('A1：本期計畫口徑統一（summarizeSessionStats、clinical-agent summary 與 buildClinicalBrief 一致且跳空週數不虛高）', async (t) => {
  const app = await startApp(t);
  const demo = await getJson<AuthorizedSnapshot>(app, '/api/demo?caseId=CP-001', 'medical');
  assert.equal(demo.status, 200);
  const scope = selectPlanScopeSessions(demo.data.sessions, demo.data.plan);
  const period = planSummary(demo.data.sessions, demo.data.plan);
  const stats = summarizeSessionStats(scope.sessions, demo.data.plan);

  assert.equal(scope.scope, 'plan');
  assert.equal(stats.count, 13);
  assert.equal(stats.totalMinutes, 214);
  assert.equal(stats.totalWorkKj, 339.3);
  assert.equal(period.percent, 108);

  const summaryRes = await postJson<ClinicalAgentResult>(app, '/api/clinical-agent?caseId=CP-001', 'medical', {
    action: 'summary',
  });
  assert.equal(summaryRes.status, 200);
  assert.match(summaryRes.data.summary, /本期計畫 13 場.*108%/);
  assert.match(summaryRes.data.bullets[0], /214 分鐘/);
  assert.match(summaryRes.data.bullets[0], /339\.3 kJ/);

  const briefRes = await getJson<ClinicalBrief>(app, '/api/clinical-brief?caseId=CP-001', 'medical');
  assert.equal(briefRes.status, 200);
  assert.match(briefRes.data.handoff.draftNote, /本期計畫完成率 108%（13\/12 場）/);
  assert.match(briefRes.data.handoff.draftNote, /214 分鐘/);
  assert.match(briefRes.data.handoff.draftNote, /339\.3 kJ/);
});

test('B6：雙層護欄攔截、零誤殺、無 exercise-detail 遮罩不外洩藥名且不誤報 0 分、CP-010 無用藥與 focus=[medications]', async (t) => {
  const db = await openTestDb(t);
  await seedDemoCases(db, () => Date.now());
  const app = await createApp({ db, authenticator });

  // 1. 護欄正例（必攔截）
  for (const msg of [
    '停用康肯',
    '暫停 Amlodipine',
    '把心率上限設成 140',
    '這樣算肌少症嗎？',
    '這是心衰竭嗎？',
    '可以停康肯嗎',
  ]) {
    const res = await postJson<ClinicalAgentResult>(app, '/api/clinical-agent?caseId=CP-001', 'medical', { message: msg });
    assert.equal(res.status, 200);
    assert.equal(res.data.blocked, true, `應該攔截：${msg}`);
    assert.equal(res.data.action, 'prescription', `應該轉 prescription：${msg}`);
  }

  // 2. 護欄反例（不得誤殺）
  for (const msg of [
    '目前有沒有肌少症指標？',
    '這週有沒有異常場次？',
    '目前用藥劑量有哪些',
    '達利全會減緩運動心率嗎？',
  ]) {
    const res = await postJson<ClinicalAgentResult>(app, '/api/clinical-agent?caseId=CP-001', 'medical', { message: msg });
    assert.equal(res.status, 200);
    assert.equal(res.data.blocked, undefined, `不應誤殺：${msg}`);
  }
  const doseQuery = await postJson<ClinicalAgentResult>(app, '/api/clinical-agent?caseId=CP-001', 'medical', {
    message: '目前用藥劑量有哪些',
  });
  assert.equal(doseQuery.data.action, 'medications');
  assert.match(doseQuery.data.bullets[0], /不提供劑量調整或開藥建議/);

  // 3. CP-010 無用藥誠實不補充
  const medicalBToken = `test:${demoProfiles.find((p) => p.id === 'medical-b')!.authUserId}`;
  const cp010Res = await app.handle(new Request('http://127.0.0.1:4173/api/clinical-agent?caseId=CP-010', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${medicalBToken}` },
    body: JSON.stringify({ action: 'medications' }),
  }));
  assert.equal(cp010Res.status, 200);
  const cp010Data = await cp010Res.json() as ClinicalAgentResult;
  assert.match(cp010Data.bullets[0], /資料庫目前尚無用藥登錄紀錄，不另做補充/);

  // 4. focus=['medications'] 標題不再誤稱指標平穩或 0 項指標待留意
  const medFocusOnly = await postJson<ClinicalAgentResult>(app, '/api/clinical-agent?caseId=CP-001', 'medical', {
    action: 'medications',
    focus: ['medications'],
  });
  assert.equal(medFocusOnly.status, 200);
  assert.match(medFocusOnly.data.viewpoint?.headline ?? '', /本次僅檢視用藥與服藥資料庫紀錄/);
  assert.doesNotMatch(medFocusOnly.data.viewpoint?.headline ?? '', /0 項指標待留意/);

  // 5. 移除 exercise-detail 後：停用康肯仍攔截且不外洩藥名；brief/alerts/summary 不誤報 0 分或無缺測
  await db.query(
    `update access_links set scopes = $1 where case_id = 'CP-001' and account_id = 'medical'`,
    [['exercise-summary', 'version-verify']],
  );
  const maskedBlock = await postJson<ClinicalAgentResult>(app, '/api/clinical-agent?caseId=CP-001', 'medical', {
    message: '停用康肯',
  });
  assert.equal(maskedBlock.status, 200);
  assert.equal(maskedBlock.data.blocked, true);
  assert.doesNotMatch(JSON.stringify(maskedBlock.data), /康肯|Bisoprolol/);

  const maskedBrief = await getJson<ClinicalBrief>(app, '/api/clinical-brief?caseId=CP-001', 'medical');
  assert.equal(maskedBrief.status, 200);
  const qStep = maskedBrief.data.steps.find((s) => s.id === 'quality')!;
  const rStep = maskedBrief.data.steps.find((s) => s.id === 'risk')!;
  assert.equal(qStep.status, 'warn');
  assert.match(qStep.detail, /未包含逐分鐘心率明細/);
  assert.equal(rStep.status, 'warn');
  assert.match(rStep.detail, /因心率超限中止.*不推估分鐘數/);

  const maskedAlerts = await postJson<ClinicalAgentResult>(app, '/api/clinical-agent?caseId=CP-001', 'medical', {
    action: 'alerts',
  });
  assert.equal(maskedAlerts.status, 200);
  assert.match(maskedAlerts.data.summary, /未包含逐分鐘心率明細/);
  assert.doesNotMatch(maskedAlerts.data.bullets[0], /累計 0 分鐘|無缺測/);

  const maskedSummary = await postJson<ClinicalAgentResult>(app, '/api/clinical-agent?caseId=CP-001', 'medical', {
    action: 'summary',
  });
  assert.equal(maskedSummary.status, 200);
  assert.match(maskedSummary.data.bullets[1], /未包含逐分鐘心率明細/);
});
