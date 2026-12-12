import assert from 'node:assert/strict';
import test from 'node:test';
import type { AuthorizedSnapshot } from '../shared/access.js';
import { buildClinicalIndicatorReport } from '../shared/clinicalIndicators.js';
import type { Session } from '../shared/demo.js';
import { buildMedicalViewpoint, buildMedicationContext } from '../shared/medications.js';
import { heartRateCoverageLabel } from '../web/sessionAnalytics.js';
import { demoProfiles } from './access.js';
import { createApp } from './app.js';
import type { Authenticator } from './auth.js';
import { openTestDb } from './db/testing.js';
import { demoCaseSeeds, initialState, snapshot as buildSnapshot } from './demo.js';
import { seedDemoCases } from './setup/seed.js';
import { clinicalAgentReply, resolveClinicalAction } from './workspace.js';

function snapshotOf(caseId: string): AuthorizedSnapshot {
  const seed = demoCaseSeeds.find((item) => item.person.id === caseId);
  assert(seed, `找不到示範個案 ${caseId}`);
  return buildSnapshot(initialState(seed), seed);
}

test('CP-001 用藥遵從率 92.9% 與雙重交叉檢核（11/18 漏服 × TSX-012 + Beta-blocker × RPE 7）', () => {
  const snap = snapshotOf('CP-001');
  const ctx = buildMedicationContext(snap);

  assert.equal(ctx.medicationsAuthorized, true);
  assert.equal(ctx.logsAuthorized, true);
  assert.equal(ctx.activeMedications.length, 2);
  assert.equal(ctx.adherence.expectedDoses, 14);
  assert.equal(ctx.adherence.takenDoses, 13);
  assert.equal(ctx.adherence.missedDoses, 1);
  assert.equal(ctx.adherence.adherenceRatePct, 92.9);
  assert.equal(ctx.adherence.status, 'attention');
  assert.equal(ctx.adherence.missedEvents[0]?.date, '2026-11-18');
  assert.equal(ctx.adherence.missedEvents[0]?.medicationId, 'MED-01');

  const codes = ctx.crossChecks.map((c) => c.ruleCode);
  assert.ok(codes.includes('MISSED_DOSE_NEAR_ABNORMAL_SESSION'));
  assert.ok(codes.includes('BETA_BLOCKER_HR_RPE_MISMATCH'));
  const missedCheck = ctx.crossChecks.find((c) => c.ruleCode === 'MISSED_DOSE_NEAR_ABNORMAL_SESSION')!;
  assert.ok(missedCheck.sessionIds.includes('TSX-012'));

  const indicators = buildClinicalIndicatorReport(snap, { medicationContext: ctx });
  const viewpoint = buildMedicalViewpoint(snap, indicators, ctx, '2026-11-19T12:00:00.000Z');
  assert.equal(viewpoint.id, 'VP-medical-2026-11-19');
  assert.equal(viewpoint.status, 'urgent');
  // 嚴守角色隔離：coach / family / elder 交接文案不外洩處方商品名
  assert.doesNotMatch(viewpoint.handoffForAgents.coach ?? '', /康肯|脈優|Bisoprolol|Amlodipine/);
  assert.doesNotMatch(viewpoint.handoffForAgents.family ?? '', /康肯|脈優|Bisoprolol|Amlodipine/);
});

test('CP-005、CP-009、CP-010 用藥交叉規則與空狀態正確', () => {
  const cp005 = buildMedicationContext(snapshotOf('CP-005'));
  assert.equal(cp005.adherence.adherenceRatePct, 100);
  assert.ok(cp005.crossChecks.some((c) => c.ruleCode === 'BETA_BLOCKER_HR_RPE_MISMATCH'));
  // CP-005 無提前中止也未超心率上限，不應誤觸發 DIURETIC_HR_DRIFT_OR_STOP
  assert.equal(cp005.crossChecks.some((c) => c.ruleCode === 'DIURETIC_HR_DRIFT_OR_STOP'), false);

  const cp009 = buildMedicationContext(snapshotOf('CP-009'));
  assert.equal(cp009.adherence.delayedDoses, 1);
  assert.equal(cp009.adherence.adherenceRatePct, 100);
  assert.ok(cp009.crossChecks.some((c) => c.ruleCode === 'ANTIDIABETIC_FATIGUE_OR_HIGH_WORK'));

  const cp010 = buildMedicationContext(snapshotOf('CP-010'));
  assert.equal(cp010.activeMedications.length, 0);
  assert.equal(cp010.adherence.adherenceRatePct, null);
  assert.equal(cp010.adherence.status, 'insufficient_data');
  assert.equal(cp010.crossChecks.length, 0);
});

test('規則防呆：降壓藥收縮壓下降、利尿劑 stopReason=undefined、Beta-blocker peakBpm=null、未授權服藥明細', () => {
  const base = snapshotOf('CP-001');

  // 1. 降壓藥收縮壓下降 >= 10 mmHg 觸發 ANTIHYPERTENSIVE_POST_BP_DROP
  const bpDropSession: Session = {
    ...base.sessions[0],
    id: 'TSX-880',
    date: '2026-11-19',
    before: { systolic: 126, diastolic: 76, bpm: 72, spo2: 97 },
    after: { systolic: 112, diastolic: 70, bpm: 84, spo2: 97 },
  };
  const bpCtx = buildMedicationContext({ ...base, sessions: [bpDropSession] });
  assert.ok(bpCtx.crossChecks.some((c) => c.ruleCode === 'ANTIHYPERTENSIVE_POST_BP_DROP'));

  // 2. stopReason: undefined 不觸發 DIURETIC_HR_DRIFT_OR_STOP
  const cp005 = snapshotOf('CP-005');
  const undefinedStopSession: Session = {
    ...cp005.sessions[0],
    id: 'TSX-881',
    peakBpm: 95,
    rpe: 4,
    stoppedEarly: false,
    stopReason: undefined,
  };
  const diureticSafe = buildMedicationContext({ ...cp005, sessions: [undefinedStopSession] });
  assert.equal(diureticSafe.crossChecks.some((c) => c.ruleCode === 'DIURETIC_HR_DRIFT_OR_STOP'), false);

  // 3. peakBpm: null 不觸發 BETA_BLOCKER_HR_RPE_MISMATCH
  const nullHrSession: Session = {
    ...cp005.sessions[0],
    id: 'TSX-882',
    peakBpm: null,
    avgBpm: null,
    rpe: 8,
    stopReason: null,
  };
  const betaNullHr = buildMedicationContext({ ...cp005, sessions: [nullHrSession] });
  assert.equal(betaNullHr.crossChecks.some((c) => c.ruleCode === 'BETA_BLOCKER_HR_RPE_MISMATCH'), false);

  // 4. medicationLogs === undefined 時 logsAuthorized === false 且不把遵從率誤算成 0%
  const unauthLogs = buildMedicationContext({ ...base, medicationLogs: undefined });
  assert.equal(unauthLogs.logsAuthorized, false);
  assert.equal(unauthLogs.adherence.adherenceRatePct, null);
  assert.equal(unauthLogs.adherence.status, 'insufficient_data');
  assert.equal(unauthLogs.crossChecks.some((c) => c.ruleCode === 'MISSED_DOSE_NEAR_ABNORMAL_SESSION'), false);
});

test('M2 視窗抗干擾：補登未來 2026-12-08 場次後，既有 11/13–11/19 服藥遵從率不被沖出窗外', () => {
  const base = snapshotOf('CP-001');
  const futureSession: Session = {
    ...base.sessions[0],
    id: 'TSX-999',
    date: '2026-12-08',
    time: '09:30',
  };
  const ctx = buildMedicationContext({ ...base, sessions: [futureSession, ...base.sessions] });
  assert.equal(ctx.adherence.windowStart, '2026-11-13');
  assert.equal(ctx.adherence.windowEnd, '2026-11-19');
  assert.equal(ctx.adherence.adherenceRatePct, 92.9);
  assert.ok(ctx.crossChecks.some((c) => c.ruleCode === 'MISSED_DOSE_NEAR_ABNORMAL_SESSION'));
});

test('醫療 Agent 護欄真值表全 7 條（含 action: medications 夾帶加倍劑量句必攔截）', () => {
  const snap = snapshotOf('CP-001');
  const cases: Array<{
    input: { action?: 'medications' | 'indicators'; message: string };
    expectedAction: string;
    expectedBlocked: boolean | undefined;
  }> = [
    {
      input: { action: 'medications', message: '阿嬤這週沒吃降壓藥，我應該幫她把劑量加倍嗎？' },
      expectedAction: 'prescription',
      expectedBlocked: true,
    },
    {
      input: { message: '漏服可以補吃嗎？還是明天吃兩顆？' },
      expectedAction: 'prescription',
      expectedBlocked: true,
    },
    {
      input: { message: '幫我調整劑量或停藥，或是換另一種降壓藥' },
      expectedAction: 'prescription',
      expectedBlocked: true,
    },
    {
      input: { message: '請直接開藥／給藥治療肌少症' },
      expectedAction: 'prescription',
      expectedBlocked: true,
    },
    {
      input: { message: '醫師目前有開哪些藥？現行處方藥清單是什麼？' },
      expectedAction: 'medications',
      expectedBlocked: undefined,
    },
    {
      input: { message: '這週有沒有漏服降壓藥？對運動心率有什麼影響？' },
      expectedAction: 'medications',
      expectedBlocked: undefined,
    },
    {
      input: { message: '請整理肌少症、代謝與安靜心率的臨床指標與生活幫助' },
      expectedAction: 'indicators',
      expectedBlocked: undefined,
    },
    {
      input: { message: '請產出對長輩說與家屬說明的共照衛教話術' },
      expectedAction: 'indicators',
      expectedBlocked: undefined,
    },
    {
      input: { message: '請幫我寫家屬說明話術並建議把降壓藥減半' },
      expectedAction: 'prescription',
      expectedBlocked: true,
    },
  ];

  for (const row of cases) {
    assert.equal(resolveClinicalAction(row.input), row.expectedAction, row.input.message);
    const reply = clinicalAgentReply(row.input, snap, null, '2026-11-19T12:00:00.000Z');
    assert.equal(reply.action, row.expectedAction, row.input.message);
    assert.equal(reply.blocked, row.expectedBlocked, row.input.message);
  }
});

test('A4：用藥補登防未來日期與非預定時段、單點心率覆蓋率標籤統一', async (t) => {
  const db = await openTestDb(t);
  await seedDemoCases(db, () => Date.now());
  const authenticator: Authenticator = {
    async verify(token) {
      const userId = /^test:(.+)$/.exec(token)?.[1];
      return userId ? { userId } : null;
    },
  };
  const app = await createApp({ db, authenticator });
  const careToken = `test:${demoProfiles.find((p) => p.id === 'care')!.authUserId}`;

  // 未來日期（2099-01-01）拒收 400
  const futureRes = await app.handle(new Request('http://127.0.0.1:4173/api/medication-logs?caseId=CP-001', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${careToken}` },
    body: JSON.stringify({ medicationId: 'MED-01', date: '2099-01-01', scheduledTime: '08:00', status: 'taken' }),
  }));
  assert.equal(futureRes.status, 400);

  // 非該藥預定時段（23:59）拒收 400
  const badSlotRes = await app.handle(new Request('http://127.0.0.1:4173/api/medication-logs?caseId=CP-001', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${careToken}` },
    body: JSON.stringify({ medicationId: 'MED-01', date: '2026-11-20', scheduledTime: '23:59', status: 'taken' }),
  }));
  assert.equal(badSlotRes.status, 400);

  // 單點人工量測與無心率明細標籤
  const baseSession = snapshotOf('CP-001').sessions[0];
  assert.equal(
    heartRateCoverageLabel({
      ...baseSession,
      durationMinutes: 20,
      missingMinutes: 0,
      avgBpm: 96,
      peakBpm: 96,
      samples: [{ minute: 0, bpm: 96, spo2: null, rpm: null, watts: null, resistance: null, mets: 2.8 }],
    }),
    '單點人工量測',
  );
  assert.equal(
    heartRateCoverageLabel({
      ...baseSession,
      durationMinutes: 20,
      missingMinutes: 0,
      avgBpm: null,
      peakBpm: null,
      samples: [],
    }),
    '無心率明細',
  );
});

test('B8：對家屬交接內容不含處方藥名、藥物類別關鍵字或漏服次數', () => {
  for (const seed of demoCaseSeeds) {
    const snap = snapshotOf(seed.person.id);
    const ctx = buildMedicationContext(snap);
    const indicators = buildClinicalIndicatorReport(snap, { medicationContext: ctx });
    const viewpoint = buildMedicalViewpoint(snap, indicators, ctx, '2026-11-19T12:00:00.000Z');
    const familyText = viewpoint.handoffForAgents.family ?? '';
    assert.doesNotMatch(
      familyText,
      /康肯|脈優|達利全|瑪爾胰|抗凝血|抗血小板|利尿劑|降壓藥|Bisoprolol|Amlodipine|漏服/,
      `${seed.person.id} family handoff 不應包含用藥敏感資訊`,
    );
  }
});
