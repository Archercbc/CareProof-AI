import assert from 'node:assert/strict';
import test from 'node:test';
import type { AuthorizedSnapshot } from '../shared/access.js';
import { buildClinicalIndicatorReport } from '../shared/clinicalIndicators.js';
import type { Session } from '../shared/demo.js';
import { buildMedicationContext } from '../shared/medications.js';
import { demoCaseSeeds, initialState, snapshot as buildSnapshot } from './demo.js';

function snapshotOf(caseId: string): AuthorizedSnapshot {
  const seed = demoCaseSeeds.find((item) => item.person.id === caseId);
  assert(seed, `找不到示範個案 ${caseId}`);
  return buildSnapshot(initialState(seed), seed);
}

test('10 個示範個案臨床指標狀態符合規格對照表（無數值矛盾）', () => {
  const expected: Record<string, { sarcopenia: string; metabolic: string; cardiac_resting_hr: string }> = {
    'CP-001': { sarcopenia: 'improving', metabolic: 'improving', cardiac_resting_hr: 'attention' },
    'CP-002': { sarcopenia: 'insufficient_data', metabolic: 'stable', cardiac_resting_hr: 'attention' },
    'CP-003': { sarcopenia: 'insufficient_data', metabolic: 'stable', cardiac_resting_hr: 'stable' },
    'CP-004': { sarcopenia: 'stable', metabolic: 'attention', cardiac_resting_hr: 'attention' },
    'CP-005': { sarcopenia: 'insufficient_data', metabolic: 'attention', cardiac_resting_hr: 'attention' },
    'CP-006': { sarcopenia: 'stable', metabolic: 'stable', cardiac_resting_hr: 'stable' },
    'CP-007': { sarcopenia: 'insufficient_data', metabolic: 'attention', cardiac_resting_hr: 'attention' },
    'CP-008': { sarcopenia: 'insufficient_data', metabolic: 'stable', cardiac_resting_hr: 'stable' },
    'CP-009': { sarcopenia: 'insufficient_data', metabolic: 'attention', cardiac_resting_hr: 'stable' },
    'CP-010': { sarcopenia: 'insufficient_data', metabolic: 'stable', cardiac_resting_hr: 'stable' },
  };

  for (const [caseId, exp] of Object.entries(expected)) {
    const snap = snapshotOf(caseId);
    const med = buildMedicationContext(snap);
    const report = buildClinicalIndicatorReport(snap, { medicationContext: med });
    assert.equal(report.overallRiskWindowLabel, '近 3 日即時安全評估');
    assert.equal(report.cards.length, 3, caseId);
    const byKey = Object.fromEntries(report.cards.map((card) => [card.key, card.status]));
    assert.deepEqual(byKey, exp, `個案 ${caseId} 狀態不符`);
  }
});

test('CP-001 三張指標卡數值、生活幫助與長期/近期並陳摘要正確', () => {
  const snap = snapshotOf('CP-001');
  const med = buildMedicationContext(snap);
  const report = buildClinicalIndicatorReport(snap, { medicationContext: med });

  const sarco = report.cards.find((c) => c.key === 'sarcopenia')!;
  const grip = sarco.metrics.find((m) => m.id === 'gripKg')!;
  assert.equal(grip.baselineValue, 16.4);
  assert.equal(grip.currentValue, 18.1);
  assert.equal(grip.delta, 1.7);
  assert.ok(sarco.lifeBenefit.activities.length >= 2);
  assert.ok(sarco.lifeBenefit.encouragementPrompt.length > 0);
  assert.ok(sarco.lifeBenefit.caregiverWatchTip.length > 0);

  const metabolic = report.cards.find((c) => c.key === 'metabolic')!;
  const vo2 = metabolic.metrics.find((m) => m.id === 'vo2max')!;
  assert.equal(vo2.baselineValue, 15.8);
  assert.equal(vo2.currentValue, 17.2);
  assert.equal(vo2.delta, 1.4);

  const cardiac = report.cards.find((c) => c.key === 'cardiac_resting_hr')!;
  assert.match(cardiac.summary, /76.*72/);
  assert.match(cardiac.summary, /TSX-012/);
  assert.ok(cardiac.linkedMedicationIds.includes('MED-01'));
});

test('JS 邊界防呆：spo2 === null 不誤判低血氧、peakBpm === null 不誤判超限、同動作重訓不跨動作混算', () => {
  const baseSnap = snapshotOf('CP-003');
  const nullSpo2Session: Session = {
    ...baseSnap.sessions[0],
    id: 'TSX-901',
    date: '2026-11-19',
    time: '10:00',
    missingMinutes: 0,
    gap: null,
    peakBpm: null,
    avgBpm: null,
    stopReason: null,
    stoppedEarly: false,
    before: { systolic: 120, diastolic: 74, bpm: 70, spo2: 97 },
    after: null,
    samples: [{ minute: 0, bpm: null, rpm: 45, watts: 35, resistance: 2, mets: 2.8, spo2: null }],
  };
  const snapWithNulls: AuthorizedSnapshot = {
    ...baseSnap,
    sessions: [nullSpo2Session],
    medications: [],
    medicationLogs: [],
  };
  const report = buildClinicalIndicatorReport(snapWithNulls);
  const cardiac = report.cards.find((c) => c.key === 'cardiac_resting_hr')!;
  // spo2 === null 絕不觸發低血氧，peakBpm === null 絕不觸發超上限
  assert.equal(cardiac.status, 'stable');
  assert.match(cardiac.summary, /未見超限、低血氧/);
  assert.doesNotMatch(cardiac.summary, /血氧低於 92%|出現心率超限/);

  // 同動作重訓比對：按日期排序且不跨動作混算
  const strA: Session = {
    ...baseSnap.sessions[0],
    id: 'TSX-950',
    date: '2026-11-10',
    time: '09:00',
    equipment: 'strength',
    strength: [{ exercise: '坐姿推胸', sets: 2, reps: 10, concentricKg: 25, eccentricKg: 28 }],
  };
  const strB: Session = {
    ...baseSnap.sessions[0],
    id: 'TSX-951',
    date: '2026-11-15',
    time: '09:00',
    equipment: 'strength',
    strength: [{ exercise: '腿部推蹬', sets: 2, reps: 12, concentricKg: 18, eccentricKg: 20 }],
  };
  const strC: Session = {
    ...baseSnap.sessions[0],
    id: 'TSX-952',
    date: '2026-11-19',
    time: '09:00',
    equipment: 'strength',
    strength: [{ exercise: '腿部推蹬', sets: 2, reps: 12, concentricKg: 22, eccentricKg: 26 }],
  };
  const strReport = buildClinicalIndicatorReport({
    ...baseSnap,
    baselines: [],
    sessions: [strC, strA, strB], // 故意打亂順序
  });
  const sarco = strReport.cards.find((c) => c.key === 'sarcopenia')!;
  assert.equal(sarco.status, 'improving');
  const strengthMetric = sarco.metrics.find((m) => m.id === 'strengthSameExercise')!;
  assert.match(strengthMetric.label, /腿部推蹬/);
  assert.equal(strengthMetric.baselineValue, 18);
  assert.equal(strengthMetric.currentValue, 22);
  assert.equal(strengthMetric.delta, 4);
});

test('focus 僅指定 medications 時 cards 回傳空陣列', () => {
  const snap = snapshotOf('CP-001');
  const report = buildClinicalIndicatorReport(snap, { focus: ['medications'] });
  assert.deepEqual(report.activeFocus, ['medications']);
  assert.deepEqual(report.cards, []);
});

test('A2：0 場次或無心率樣本時 metMinutes7d 與 peakBpm14d 維持 currentValue=null 且帶正確 comparisonKind', () => {
  const base = snapshotOf('CP-001');
  const emptySnap: AuthorizedSnapshot = {
    ...base,
    sessions: [],
    baselines: [],
    alerts: [],
  };
  const report = buildClinicalIndicatorReport(emptySnap);
  const metabolic = report.cards.find((c) => c.key === 'metabolic')!;
  const met7d = metabolic.metrics.find((m) => m.id === 'metMinutes7d')!;
  assert.equal(met7d.comparisonKind, 'target');
  assert.equal(met7d.currentValue, null);
  assert.equal(met7d.delta, null);
  assert.ok(met7d.baselineValue !== null);

  const cardiac = report.cards.find((c) => c.key === 'cardiac_resting_hr')!;
  const peak14d = cardiac.metrics.find((m) => m.id === 'peakBpm14d')!;
  assert.equal(peak14d.comparisonKind, 'ceiling');
  assert.equal(peak14d.currentValue, null);
  assert.equal(peak14d.delta, null);
  assert.ok(peak14d.baselineValue !== null);
});

test('A3：肌少症紅綠燈安全判定（低於切點微幅進步、單項退步、坐站 11 次與無性別缺值揭露）', () => {
  const base = snapshotOf('CP-001');

  // 1. 男性握力 15.0 -> 15.1 kg（仍低於 28 kg 切點）+ 30 秒坐站 10 -> 6 次（退步）=> 必為 attention
  const lowAndRegress: AuthorizedSnapshot = {
    ...base,
    person: { ...base.person, sex: 'male' },
    sessions: [],
    baselines: [
      { ...base.baselines[0], date: '2026-10-01', gripKg: 15.0, sitToStand: 10 },
      { ...base.baselines[1], date: '2026-11-15', gripKg: 15.1, sitToStand: 6 },
    ],
  };
  const r1 = buildClinicalIndicatorReport(lowAndRegress).cards.find((c) => c.key === 'sarcopenia')!;
  assert.equal(r1.status, 'attention');
  assert.match(r1.summary, /28\.0 kg/);
  assert.match(r1.summary, /退步/);

  // 2. 握力達標且進步（28 -> 30 kg），但 30 秒坐站由 15 退步至 13 次 => 必為 attention
  const mixedRegress: AuthorizedSnapshot = {
    ...base,
    person: { ...base.person, sex: 'male' },
    sessions: [],
    baselines: [
      { ...base.baselines[0], date: '2026-10-01', gripKg: 28.0, sitToStand: 15 },
      { ...base.baselines[1], date: '2026-11-15', gripKg: 30.0, sitToStand: 13 },
    ],
  };
  const r2 = buildClinicalIndicatorReport(mixedRegress).cards.find((c) => c.key === 'sarcopenia')!;
  assert.equal(r2.status, 'attention');

  // 3. 30 秒坐站 11 次（< 12 切點）=> 必為 attention
  const sit11: AuthorizedSnapshot = {
    ...base,
    person: { ...base.person, sex: 'female' },
    sessions: [],
    baselines: [
      { ...base.baselines[0], date: '2026-10-01', gripKg: 20.0, sitToStand: 11 },
      { ...base.baselines[1], date: '2026-11-15', gripKg: 21.0, sitToStand: 11 },
    ],
  };
  const r3 = buildClinicalIndicatorReport(sit11).cards.find((c) => c.key === 'sarcopenia')!;
  assert.equal(r3.status, 'attention');

  // 4. person.sex === undefined 時 dataGaps 必註明無法套用性別握力切點
  const noSex: AuthorizedSnapshot = {
    ...base,
    person: { ...base.person, sex: undefined },
    sessions: [],
    baselines: [
      { ...base.baselines[0], date: '2026-10-01', gripKg: 20.0, sitToStand: 12 },
      { ...base.baselines[1], date: '2026-11-15', gripKg: 22.0, sitToStand: 14 },
    ],
  };
  const r4 = buildClinicalIndicatorReport(noSex).cards.find((c) => c.key === 'sarcopenia')!;
  assert.ok(r4.dataGaps.some((g) => g.includes('未登錄生理性別')));
});
