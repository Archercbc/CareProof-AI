import assert from 'node:assert/strict';
import test from 'node:test';
import type { AuthorizedSnapshot, Link } from '../shared/access.js';
import { answerFamilyQuestion, familyAgentReport } from '../shared/familyAgent.js';
import { familyReports } from '../web/familyReports.js';
import { demoProfiles } from './access.js';
import { initialState, snapshot } from './demo.js';
import { project } from './workspace.js';

// 家屬視角：用預設的家屬帳號與授權範圍投影，與真實登入後看到的資料一致
function familyView(): AuthorizedSnapshot {
  const profile = demoProfiles.find(({ role }) => role === 'family');
  assert.ok(profile, '示範帳號缺少家屬');
  const link: Link = {
    id: 'LINK-family',
    account: { id: profile.id, username: profile.username, name: profile.name, role: 'family', organization: null, scopes: [...profile.scopes] },
    caseId: 'CP-001',
    scopes: [...profile.scopes],
    grantedAt: '2026-11-01T00:00:00.000Z',
    expiresAt: '2026-12-31T00:00:00.000Z',
    notifications: true,
    status: 'active',
    revokedAt: null,
  };
  return project(snapshot(initialState()), false, link, []);
}

const view = familyView();
const report = familyAgentReport(view);

test('本週摘要分開計算有運動、達到目標和提早停止', () => {
  const week = report.history.find((item) => item.current);
  assert.ok(week);
  assert.equal(week.weekStart, '2026-11-16');
  assert.equal(week.sessions, 4);
  assert.equal(week.minutes, 64);
  assert.equal(week.completed, 3);
  assert.equal(week.stopped, 1);

  const previous = report.history.find((item) => item.weekStart === '2026-11-09');
  assert.ok(previous);
  assert.equal(previous.sessions, 5);
  assert.equal(previous.completed, 2);
  assert.equal(previous.stopped, 0);
});

test('週報與 Agent 使用同一個授權截止日，不提前計入截止日後的場次', () => {
  const cutoff = { ...view, familyReportThrough: '2026-11-18' };
  const [week] = familyReports(cutoff);
  assert.deepEqual([week.count, week.minutes, week.completed, week.stopped], [3, 44, 2, 1]);
  const answer = answerFamilyQuestion('本週提早停止幾次？', cutoff);
  assert.match(answer.reply, /運動 3 次.*共 44 分鐘.*達到場次目標 2 次，提早停止 1 次/);
  assert.ok(!answer.sources.includes('TSX-013'));
  assert.match(answerFamilyQuestion('11/19', cutoff).reply, /沒有奶奶的運動紀錄/);
});

test('問上週不會跳過沒有場次的一週，今天的停止不挪用舊事件', () => {
  const sparse = { ...view, sessions: view.sessions.filter((session) => ['TSX-002', 'TSX-012', 'TSX-013'].includes(session.id)) };
  assert.match(answerFamilyQuestion('上週有沒有類似的情況？', sparse).reply, /上週沒有運動紀錄/);
  const today = answerFamilyQuestion('奶奶今天為什麼停下來？', sparse);
  assert.match(today.reply, /沒有提早停止/);
  assert.ok(!today.sources.includes('TSX-012'));
});

test('家屬視角只拿到摘要：沒有逐分鐘取樣與心率', () => {
  assert.ok(view.sessions.every((session) => session.samples.length === 0 && session.peakBpm === null && session.after === null));
  assert.match(report.input.scope, /家屬授權/);
  assert.equal(report.input.sessionCount, view.sessions.length);
});

test('風險等級為「緊急」', () => {
  assert.equal(report.risk.level, 'urgent');
});

test('主動通知包含 11/18 心跳很快而停止，轉述長輩原話', () => {
  const stop = report.notifications.find((note) => note.sessionId === 'TSX-012' && note.level === 'urgent');
  assert.ok(stop, '缺少心跳過快的通知');
  assert.ok(stop.message.includes('「心跳好快、很喘，沒辦法繼續運動。」'));
  assert.match(stop.message, /第 11 分鐘/);
  assert.match(stop.message, /不是資料不見/);
  assert.match(stop.suggestion, /打電話關心/);
  assert.ok(report.notifications.some((note) => note.sessionId === 'TSX-013' && note.level === 'info' && /20 分鐘/.test(note.title)));
});

test('通知新的在前，且不含心率數值', () => {
  const times = report.notifications.map(({ time }) => time);
  assert.deepEqual(times, [...times].sort().reverse());
  for (const note of report.notifications) {
    // 119 為緊急電話，不是量測值
    const text = `${note.title}${note.message}${note.suggestion}`.replaceAll('119', '');
    assert.doesNotMatch(text, /bpm/i, note.id);
    assert.doesNotMatch(text, /\d{3}/, `${note.id} 出現三位數（可能是心率）`);
  }
});

test('近況問答提到第 11 分鐘停下', () => {
  const answer = answerFamilyQuestion('奶奶最近好嗎？', view);
  assert.equal(answer.intent, 'recent');
  assert.match(answer.reply, /11 分鐘/);
  assert.ok(answer.sources.includes('TSX-012'));
});

test('照護進度問答以目前照護待辦與求助狀態為準', () => {
  const tasks = {
    ...view,
    task: { id: '', status: 'followup' as const, report: '', owner: '', due: '' },
  };
  assert.match(answerFamilyQuestion('照護進度如何？', tasks).reply, /居服員已回訪，等待結案/);
  assert.match(answerFamilyQuestion('求助有人接手了嗎？', {
    ...tasks, help: { status: 'notified', recipient: '' },
  }).reply, /求助已發出，等待居服員接手/);
  assert.match(answerFamilyQuestion('照護進度', view).reply, /目前沒有可顯示的照護進度/);
});

test('指定日期 11/12 回答當天的歷史紀錄', () => {
  const answer = answerFamilyQuestion('11/12', view);
  assert.equal(answer.intent, 'history');
  assert.match(answer.reply, /11\/12/);
  assert.match(answer.reply, /完成 20 分鐘/);
  assert.doesNotMatch(answer.reply, /心率超過/);
  assert.ok(answer.sources.includes('TSX-007'));
});

test('需要擔心嗎：陳述事實、建議聯繫居服員，不做診斷', () => {
  const answer = answerFamilyQuestion('需要擔心嗎？', view);
  assert.equal(answer.intent, 'concern');
  assert.match(answer.reply, /居服員/);
  assert.match(answer.reply, /無法判斷/);
  assert.doesNotMatch(answer.reply, /可能是|罹患|疾病|心臟病|應該是|服藥/);
});

test('上週與事件問題各自對應意圖，無關問題回報可回答範圍', () => {
  assert.equal(answerFamilyQuestion('上週運動狀況', view).intent, 'history');
  assert.equal(answerFamilyQuestion('11/18 發生什麼事？', view).intent, 'event');
  assert.equal(answerFamilyQuestion('為什麼停下來？', view).intent, 'event');
  assert.equal(answerFamilyQuestion('晚餐吃什麼', view).intent, 'scope');
});
