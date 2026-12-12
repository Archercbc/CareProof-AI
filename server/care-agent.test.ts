import assert from 'node:assert/strict';
import test from 'node:test';
import { answerCareQuestion, buildCareBrief, careHandoffDraft } from '../shared/careAgent.js';
import type { DemoSnapshot } from '../shared/demo.js';
import { initialState, seedForCase, snapshot } from './demo.js';

function fixture(caseId: string): DemoSnapshot {
  const seed = seedForCase(caseId);
  return snapshot(initialState(seed), seed);
}

test('照護摘要依目前個案區分缺測、心率超限和長輩自述不適', () => {
  const gap = buildCareBrief(fixture('CP-002'));
  const fatigue = buildCareBrief(fixture('CP-009'));
  const heart = buildCareBrief(fixture('CP-004'));
  assert.equal(gap.person.name, '陳伯伯');
  assert.ok(gap.attention.some(({ kind, source, detail }) =>
    kind === 'gap' && source.includes('TSX-100') && detail.includes('第 8–12 分鐘')));
  assert.ok(fatigue.attention.some(({ kind, source, detail }) =>
    kind === 'fatigue' && source.includes('TSX-801') && detail.includes('我有點喘，先休息。')));
  assert.ok(fatigue.attention.every(({ kind }) => kind !== 'heart-rate'));
  assert.ok(heart.attention.some(({ kind, source }) => kind === 'heart-rate' && source.includes('TSX-301')));
  assert.doesNotMatch(careHandoffDraft(heart), /已電話關懷|王奶奶/);
  assert.match(answerCareQuestion(fatigue, '這次為什麼停？'), /TSX-801.*自述/);
  assert.doesNotMatch(answerCareQuestion(fatigue, '這次為什麼停？'), /超過上限/);
  assert.match(answerCareQuestion(gap, '這是資料不見嗎？'), /TSX-100.*原因待確認/);
});

test('求助、已排定的回訪和處理期限依已寫入的待辦呈現', () => {
  const state = fixture('CP-002');
  const brief = buildCareBrief({
    ...state,
    help: { status: 'notified', recipient: '林怡君' },
    task: { id: 'CARE-102', status: 'adjusted', owner: '高敏慈', due: '2026-11-25T13:30:00+08:00', report: '手環可能鬆了' },
  });
  assert.equal(brief.status.heading, '本人求助待接手');
  assert.equal(brief.next[0].owner, '林怡君');
  assert.ok(brief.next.some(({ owner, due, source }) =>
    owner === '高敏慈' && due === '2026-11-25T13:30:00+08:00' && source === 'CARE-102'));
  assert.doesNotMatch(careHandoffDraft(brief), /已完成回訪/);
  assert.match(careHandoffDraft(brief), /CARE-102/);
});

test('沒有運動計畫、原始場次或安全結果時不補入範例值', () => {
  const state = fixture('CP-003');
  const empty = buildCareBrief({ ...state, sessions: [], plan: null, alerts: [] });
  assert.equal(empty.attention.length, 0);
  assert.doesNotMatch(careHandoffDraft(empty), /\/ 4 次|沒有發生|已完成/);
  assert.match(answerCareQuestion(empty, '這次為什麼停？'), /沒有可確認的提早停止紀錄/);
});
