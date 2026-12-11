import assert from 'node:assert/strict';
import test from 'node:test';
import { initialState, snapshot } from './demo.js';
import { chatReply, project } from './workspace.js';

const data = snapshot(initialState());
const elder = project(data, true, null, []);
const ask = (message: string) => chatReply(message, elder, true, null);

test('長輩可以打招呼、聊心情和請小幫手鼓勵自己', () => {
  assert.match(ask('哈囉').reply, new RegExp(data.person.name));
  assert.equal(ask('陪我聊聊').intent, 'chat');
  assert.match(ask('今天很開心').reply, /開心/);
  assert.match(ask('我今天不開心').reply, /聽|陪/);
  assert.match(ask('有點孤單').reply, /陪/);
  assert.match(ask('幫我加油').reply, /加油/);
  assert.match(ask('我正要去運動，幫我加油').reply, /加油/);
  assert.equal(ask('謝謝你').intent, 'chat');
  assert.equal(ask('我想查這次運動的完成時間').intent, 'record');
});

test('提醒只提供設定入口，沒有代替本人設定或推測用藥狀態', () => {
  for (const message of ['喝水提醒', '幫我提醒運動', '提醒我吃藥', '我的提醒有哪些？']) {
    const answer = ask(message);
    assert.equal(answer.intent, 'reminders');
    assert.doesNotMatch(answer.reply, /已設定|已安排|已通知|\d+ 點/);
  }
  assert.match(ask('用藥提醒').reply, /藥袋|醫囑/);
  for (const message of ['今天已經吃藥了嗎？', '提醒我吃幾顆藥？', '我忘了吃藥，可以補吃嗎？']) {
    const answer = ask(message);
    assert.equal(answer.intent, 'scope');
    assert.match(answer.reply, /藥師|醫師/);
  }
});

test('緊急求助、隱私和紀錄查詢優先於閒聊，家屬沿用原本範圍', () => {
  for (const message of ['早安，我胸悶', '想聊天，身體不舒服', '提醒喝水，我有點頭暈', '吃藥後喘不過氣', '嗨，我肚子痛']) {
    assert.equal(ask(message).intent, 'help');
  }
  assert.equal(ask('哈囉，我想查授權').intent, 'scope');
  assert.equal(ask('你好，請問要怎麼治療？').intent, 'scope');
  assert.equal(ask('你好，這場心率有缺口嗎？').intent, 'record');
  assert.equal(ask('我的照護人員接手了嗎？').intent, 'status');
  const family = project(data, false, null, []);
  for (const message of ['嗨', '陪我聊天', '喝水提醒', '提醒我吃藥']) {
    assert.equal(chatReply(message, family, false, null).intent, 'scope');
  }
});
