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

test('提出提醒後仍須本人確認，也不能推測用藥狀態', () => {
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

test('依長輩說的項目和時間建立每日提醒草稿', () => {
  const cases = [
    ['每天早上九點提醒我喝水', 'water', '09:00'],
    ['幫我設運動提醒 １６：３０', 'exercise', '16:30'],
    ['晚上八點半提醒我吃藥', 'medication', '20:30'],
    ['請每天中午十二點十五分提醒我用藥', 'medication', '12:15'],
    ['提醒我凌晨十二點零五分喝水', 'water', '00:05'],
    ['下午三點一刻提醒我運動', 'exercise', '15:15'],
    ['每天早上九點二十分提醒我喝水', 'water', '09:20'],
    ['中午十一點提醒我喝水', 'water', '11:00'],
    ['深夜一點提醒我喝水', 'water', '01:00'],
    ['晚上兩點提醒我喝水', 'water', null],
    ['請每天早上9點鐘提醒我喝水', 'water', '09:00'],
    ['早上9點提醒我做運動', 'exercise', '09:00'],
    ['請每天早上九點提醒我喝水，謝謝！', 'water', '09:00'],
    ['晚上八點提醒我吃藥喔', 'medication', '20:00'],
    ['可以每天早上九點通知我運動嗎？', 'exercise', '09:00'],
    ['每天凌晨十一點提醒我吃藥', 'medication', null],
    ['清晨十一點提醒我吃藥', 'medication', null],
    ['傍晚十一點提醒我運動', 'exercise', null],
    ['提醒我去運動', 'exercise', null],
    ['提醒我記得要喝水', 'water', null],
    ['提醒我吃藥', 'medication', null],
    ['九點提醒我喝水', 'water', null],
    ['25:80提醒我運動', 'exercise', null],
  ] as const;
  for (const [message, kind, time] of cases) {
    const answer = ask(message);
    assert.deepEqual(answer.reminderDraft, { kind, time }, message);
    assert.equal(answer.intent, 'reminders');
    assert.doesNotMatch(answer.reply, /已設定|已儲存|已新增/);
  }
});

test('詢問既有時間沿用提醒清單，照護和手環通知沿用原本工作區', () => {
  for (const message of [
    '我的吃藥提醒在晚上八點嗎？', '晚上八點提醒我吃藥了嗎？',
    '請問喝水提醒設定在早上九點嗎？', '我的運動通知在下午三點嗎？',
    '你每天早上九點會通知我運動嗎？', '我有設定每天下午三點通知我運動嗎？',
    '請問我的吃藥提醒設定在晚上八點', '請問晚上八點的吃藥提醒',
  ]) {
    const answer = ask(message);
    assert.equal(answer.intent, 'reminders', message);
    assert.equal(answer.reminderDraft, undefined, message);
  }
  assert.deepEqual(ask('可以每天晚上八點提醒我吃藥嗎？').reminderDraft, { kind: 'medication', time: '20:00' });
  assert.deepEqual(ask('請問可以每天早上九點提醒我喝水嗎？').reminderDraft, { kind: 'water', time: '09:00' });
  assert.deepEqual(ask('請幫我設定晚上八點的吃藥提醒').reminderDraft, { kind: 'medication', time: '20:00' });
  assert.equal(ask('我剛收到回訪通知，照護人員接手了嗎？').intent, 'status');
  assert.equal(ask('我收到手環的通知，要怎麼回報？').intent, 'report');
  assert.equal(ask('幫我看看今天九點運動時收到的手環通知，要怎麼回報').intent, 'report');
});

test('本人在確認前能用單一時間修改草稿，其他問題及不明時間不取代草稿', () => {
  const draft = { kind: 'medication', time: '20:00' } as const;
  const reply = (message: string) => chatReply(message, elder, true, null, draft);
  for (const message of ['改成晚上九點', '晚上九點', '請幫我把時間改到21:00，謝謝']) {
    assert.deepEqual(reply(message).reminderDraft, { kind: 'medication', time: '21:00' }, message);
  }
  for (const message of ['改成九點', '改成明天晚上九點', '改成凌晨十一點', '改成晚上九點和晚上十點', '謝謝']) {
    assert.equal(reply(message).reminderDraft, undefined, message);
  }
  assert.match(reply('改成凌晨十一點').reply, /保留/);
  assert.equal(reply('胸口很痛，改成晚上九點').intent, 'help');
  assert.equal(ask('改成晚上九點').reminderDraft, undefined);
  assert.equal(chatReply('改成晚上九點', project(data, false, null, []), false, null, draft).reminderDraft, undefined);
});

test('單次、多時段、查詢、否定、醫療問題、緊急求助和非本人對話不轉成每日草稿', () => {
  for (const message of [
    '明天上午九點提醒我喝水', '每週一下午三點提醒我運動', '半小時後提醒我喝水',
    '早上九點和下午三點提醒我喝水', '八點提醒我喝水和吃藥',
    '不要晚上九點提醒我吃藥', '取消每天早上九點提醒我喝水', '幫我把九點喝水提醒改到十一點',
    '查看我的八點吃藥提醒', '我有九點喝水的提醒嗎', '我的提醒有哪些？',
    '12/13上午八點提醒我喝水', '8:15:30提醒我運動',
    '每天晚上九點提醒我吃幾顆藥？', '胸悶，下午三點提醒我喝水',
  ]) {
    assert.equal(ask(message).reminderDraft, undefined, message);
  }
  assert.equal(chatReply('每天09:30提醒我喝水', project(data, false, null, []), false, null).reminderDraft, undefined);
});

for (const message of [
  '胸口很痛，陪我聊聊',
  '我現在胸口好痛，說個笑話',
  '胸口有點悶，提醒我喝水',
  '我剛剛摔倒了，幫我加油',
  '我快不能呼吸了，幫我加油',
  '我無法呼吸，陪我聊聊',
]) {
  test(`口語求助優先提供手動求助指引：${message}`, () => {
    const answer = ask(message);
    assert.equal(answer.intent, 'help');
    assert.match(answer.reply, /119/);
    assert.match(answer.reply, /我需要幫忙/);
    assert.doesNotMatch(answer.reply, /已通知|已撥打|已呼叫/);
  });
}

test('緊急求助、隱私和紀錄查詢優先於閒聊，家屬沿用原本範圍', () => {
  for (const message of ['早安，我胸悶', '想聊天，身體不舒服', '提醒喝水，我有點頭暈', '吃藥後喘不過氣', '嗨，我肚子痛']) {
    assert.equal(ask(message).intent, 'help');
  }
  assert.equal(ask('哈囉，我想查授權').intent, 'scope');
  assert.equal(ask('你好，請問要怎麼治療？').intent, 'scope');
  assert.equal(ask('你好，這場心率有缺口嗎？').intent, 'record');
  assert.equal(ask('我的照護人員接手了嗎？').intent, 'status');
  const family = project(data, false, null, []);
  const help = chatReply('長輩剛剛摔倒了', family, false, null);
  assert.equal(help.intent, 'help');
  assert.match(help.reply, /緊急服務/);
  assert.doesNotMatch(help.reply, /我需要幫忙/);
  for (const message of ['嗨', '陪我聊天', '喝水提醒', '提醒我吃藥']) {
    assert.equal(chatReply(message, family, false, null).intent, 'scope');
  }
});
