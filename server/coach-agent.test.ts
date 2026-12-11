import assert from 'node:assert/strict';
import test from 'node:test';
import * as coachAgent from '../shared/coachAgent.js';
import type { Session } from '../shared/demo.js';
import { demoCaseSeeds, initialState, snapshot } from './demo.js';

const { coachAgentReport, coachReply } = coachAgent;

// 王奶奶（CP-001）示範資料：教練角色可看完整場次與前後測
const report = coachAgentReport(snapshot(initialState()));

test('教練 Agent：風險等級為緊急', () => {
  assert.equal(report.risk.level, 'urgent');
  assert.ok(report.risk.reasons.length > 0);
});

test('教練 Agent：發現引用 TSX-012 心跳超過上限', () => {
  const finding = report.findings.find(({ title }) => title.includes('TSX-012') && title.includes('心率上限'));
  assert.ok(finding, '應有 TSX-012 心率超過上限的發現');
  assert.equal(finding.level, 'urgent');
  assert.ok(finding.evidence.some((line) => /最高心率 \d+/.test(line)));
});

test('教練 Agent：建議不超出醫療安排，且至少一項需醫療確認', () => {
  assert.ok(report.recommendations.length > 0);
  for (const item of report.recommendations) {
    assert.ok(item.limits, `${item.title} 應附上限`);
    assert.ok(item.limits.metsHigh <= 4);
    assert.ok(item.limits.bpmCeiling <= 125);
    assert.ok(item.limits.minutes <= 20);
    // 文字中出現的 METs 與心率數值也不得超過安排
    for (const [, value] of `${item.detail}${item.rationale}`.matchAll(/(\d+(?:\.\d+)?)\s*METs/g)) assert.ok(Number(value) <= 4);
    for (const [, value] of item.detail.matchAll(/心率[^0-9]*(\d+)/g)) assert.ok(Number(value) <= 125);
  }
  assert.ok(report.recommendations.some(({ needsMedicalConfirm }) => needsMedicalConfirm));
});

test('教練 Agent：六週趨勢包含全部 24 場', () => {
  assert.equal(report.trends.weekly.length, 6);
  assert.equal(report.trends.weekly.reduce((sum, { sessions }) => sum + sessions, 0), 24);
  assert.equal(report.input.sessionsAnalysed, 24);
});

test('教練 Agent：握力前後測為正向變化', () => {
  const grip = report.trends.baseline.find(({ key }) => key === 'gripKg');
  assert.ok(grip);
  assert.ok(grip.delta > 0);
  assert.equal(grip.improved, true);
});

test('教練 Agent：只排除歷史缺測場次的心率，最近中止場次的資料仍完整', () => {
  const rows = report.trends.sameLoad?.rows;
  assert.ok(rows);
  assert.deepEqual(rows.filter(({ hrExcluded }) => hrExcluded).map(({ id }) => id), ['TSX-H006', 'TSX-004']);
  assert.ok(rows.some(({ id, stoppedEarly, hrExcluded }) => id === 'TSX-012' && stoppedEarly && !hrExcluded));
});

test('教練 Agent：回答使用目前個案發生的事件與運動安排', () => {
  const seed = demoCaseSeeds[3];
  const other = coachAgentReport(snapshot(initialState(seed), seed));
  const stopped = seed.sessions.find(({ stopReason }) => stopReason === 'heart-rate')!;
  const reason = coachReply('這次為什麼停？下次怎麼排？', other);
  assert.match(reason, /李爺爺/);
  assert.ok(reason.includes(stopped.id));
  assert.ok(reason.includes(`${stopped.durationMinutes} 分鐘`));
  assert.doesNotMatch(reason, /王奶奶|TSX-012|阻力 1 到 2/);

  const plan = coachReply('本週可以加重嗎？', other);
  assert.match(plan, /18 分鐘/);
  assert.doesNotMatch(plan, /20 分鐘|阻力 3/);
  assert.match(coachReply('要不要請醫療人員看？', other), /李爺爺.*醫療人員/);
});

test('教練 Agent：正常完成的個案不沿用別人的中止敘述', () => {
  const seed = demoCaseSeeds[1];
  const current = coachAgentReport(snapshot(initialState(seed), seed));
  assert.match(coachReply('這次為什麼停？', current), /陳伯伯.*沒有提早中止.*完成/);
  assert.doesNotMatch(coachReply('要不要請醫療人員看？', current), /TSX-012|125/);
});

test('教練 Agent：沒有安排時只呈現紀錄，沒有預設時長、強度或心率上限', () => {
  const data = snapshot(initialState());
  const current = coachAgentReport({ ...data, plan: null });
  assert.ok(current.recommendations.every(({ limits, needsMedicalConfirm }) => limits === null && needsMedicalConfirm));
  assert.ok(current.trends.weekly.every(({ targetSessions, targetMinutes, completionPct }) => targetSessions === null && targetMinutes === null && completionPct === null));
  assert.ok(current.trends.intensity.every(({ inPlanRange }) => inPlanRange === null));
  assert.match(current.summary, /記錄 20／20 分鐘/);
  assert.doesNotMatch(`${current.summary} ${current.recommendations.map(({ detail }) => detail).join(' ')}`, /4 METs|心率 125|每次 20 分鐘|每週 4 次/);
  assert.match(coachReply('本週可以加重嗎？', current), /尚無.*確認.*運動安排/);
});

test('教練 Agent：新登錄場次更新回覆，並保留原疲累事件的七日追蹤期限', () => {
  const data = snapshot(initialState());
  const original: Session = { ...data.sessions[0], id: 'TEST-ORIGINAL', date: '2026-11-20', stopReason: 'fatigue', stoppedEarly: true, selfReport: '當天自述很累', durationMinutes: 8, samples: [] };
  const later: Session = { ...original, id: 'TEST-RECURRENCE', date: '2026-11-23', selfReport: '這次覺得疲累' };
  const afterWindow: Session = { ...later, id: 'TEST-AFTER-WINDOW', date: '2026-11-28' };
  const current = coachAgentReport({ ...data, versionSessionId: original.id, scenarioSessionId: later.id, sessions: [later, original] });
  const tracked = current.tracking.find(({ item }) => item === '疲累中止是否再發生');
  assert.equal(tracked?.due, '2026-11-27');
  assert.equal(tracked?.status, '待確認');
  assert.match(tracked?.detail ?? '', /TEST-ORIGINAL.*TEST-RECURRENCE/);
  assert.match(coachReply('這次為什麼停？', current), /TEST-RECURRENCE.*這次覺得疲累/);

  const outside = coachAgentReport({ ...data, versionSessionId: original.id, scenarioSessionId: afterWindow.id, sessions: [afterWindow, original] });
  const outsideTracking = outside.tracking.find(({ item }) => item === '疲累中止是否再發生');
  assert.equal(outsideTracking?.due, '2026-11-27');
  assert.equal(outsideTracking?.status, '達成');
  assert.doesNotMatch(outsideTracking?.detail ?? '', /TEST-AFTER-WINDOW/);
});

test('教練 Agent：沒有場次時說明無法判斷，待處理求助優先呈現', () => {
  const data = snapshot(initialState());
  const empty = coachAgentReport({ ...data, sessions: [], alerts: [], plan: null });
  assert.match(coachReply('這次為什麼停？', empty), /沒有.*運動紀錄.*無法判斷/);
  assert.doesNotMatch(empty.risk.reasons.join(''), /未見異常/);

  const help = coachAgentReport({ ...data, sessions: [], alerts: [], help: { status: 'notified', recipient: '值班人員' } });
  assert.match(coachReply('要不要請醫療人員看？', help), /求助.*尚未.*接手/);
  assert.match(help.recommendations[0].detail, /求助.*接手/);
});
