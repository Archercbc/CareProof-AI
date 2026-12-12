import assert from 'node:assert/strict';
import test from 'node:test';
import { createDemo, digestSource, initialState } from '../demo.js';
import type { SessionDraft } from '../../shared/demo.js';
import { lockCase } from './cases.js';
import type { Db } from './db.js';
import { loadDemo, resetDemo, saveDemo, seedDemo } from './demo-store.js';
import { openTestDb } from './testing.js';

const caseId = 'CP-001';
const createdAt = '2026-12-09T08:00:00+08:00';
const now = () => Date.parse(createdAt);

const draft = (date: string): SessionDraft => ({
  date, time: '09:40', equipment: 'cycle', durationMinutes: 20, resistance: 2, rpm: 48, bpm: 96, rpe: 4, strength: null,
});

async function seeded(t: Parameters<typeof openTestDb>[0]) {
  const db = await openTestDb(t);
  assert.equal(await seedDemo(db, caseId, createdAt, initialState), true);
  return db;
}

type NewRow = Record<string, unknown>;

function insert(db: Db, table: string, row: NewRow) {
  const columns = Object.keys(row);
  const marks = columns.map((_, index) => `$${index + 1}`).join(', ');
  return db.transaction((tx) => tx.query(`insert into ${table} (${columns.join(', ')}) values (${marks})`, Object.values(row)));
}

async function rejected(db: Db, table: string, row: NewRow) {
  await assert.rejects(insert(db, table, row));
}

test('seedDemo：已有就不再種子，回傳 false 且不改資料', async (t) => {
  const db = await seeded(t);
  const before = (await loadDemo(db, caseId)).state.salt;
  assert.equal(await seedDemo(db, caseId, createdAt, initialState), false);
  assert.equal((await loadDemo(db, caseId)).state.salt, before);
});

test('loadDemo：找不到個案狀態就丟錯', async (t) => {
  const db = await openTestDb(t);
  await assert.rejects(loadDemo(db, caseId), /CP-001/);
});

test('場次 body 往返逐位元相同，雜湊重算等於入庫的 source_digest', async (t) => {
  const db = await seeded(t);
  const rows = await db.query<{ body: string }>('select body from exercise_sessions where case_id = $1', [caseId]);
  assert.equal(rows.length, 24);
  for (const { body } of rows) assert.equal(JSON.stringify(JSON.parse(body)), body);
  const { state } = await loadDemo(db, caseId);
  const scenario = state.sessions.find(({ id }) => id === 'TSX-012');
  assert(scenario);
  const [version] = await db.query<{ source_digest: string }>('select source_digest from record_versions where case_id = $1', [caseId]);
  assert.equal(digestSource(state.salt, scenario), version.source_digest);
  assert.equal(state.sourceDigest, version.source_digest);
});

test('前插順序：新登錄的場次在最前面，重新載入後不變', async (t) => {
  const db = await seeded(t);
  const demo = await createDemo({ db, now });
  const before = (await loadDemo(db, caseId)).state.sessions.map(({ id }) => id);
  await demo.recordSessions([draft('2026-12-01'), draft('2026-12-02')]);
  const expected = ['TSX-014', 'TSX-015', ...before];
  // 第一筆草稿 a 是 TSX-014，第二筆 b 是 TSX-015；與原邏輯一致：[a, b, ...舊]
  const ids = (await loadDemo(db, caseId)).state.sessions.map(({ id }) => id);
  assert.deepEqual(ids, expected);
  assert.deepEqual((await (await createDemo({ db, now })).snapshot()).sessions.map(({ id }) => id), expected);
});

// 每張表都用同一個模式：合法的列先證明可寫，再只改一個欄位（或只撞一把鎖）確認被拒絕，
// 這樣被拒絕的原因只可能是那一個欄位。

test('唯一鍵與檢查：exercise_sessions', async (t) => {
  const db = await seeded(t);
  const valid: NewRow = {
    case_id: caseId, id: 'X-1', seq: 100, session_date: '2030-01-01', session_time: '09:40', equipment: 'cycle', body: '{}',
  };
  await rejected(db, 'exercise_sessions', { ...valid, equipment: 'rowing' });
  await rejected(db, 'exercise_sessions', { ...valid, case_id: 'NOPE' });
  await insert(db, 'exercise_sessions', valid);
  // 同 seq、不同 id 與場次鍵
  await rejected(db, 'exercise_sessions', { ...valid, id: 'X-2', session_date: '2030-01-02' });
  // 同場次鍵、不同 id 與 seq
  await rejected(db, 'exercise_sessions', { ...valid, id: 'X-3', seq: 101 });
});

test('唯一鍵與檢查：extra_intake', async (t) => {
  const db = await seeded(t);
  const valid: NewRow = {
    case_id: caseId, id: 'INT-90', seq: 1, received_at: 't', device: 'd', session_id: null,
    data_check: 'complete', handling: 'h', display: 'd',
  };
  await rejected(db, 'extra_intake', { ...valid, data_check: 'bogus' });
  await rejected(db, 'extra_intake', { ...valid, case_id: 'NOPE' });
  await insert(db, 'extra_intake', valid);
  // 同 seq、不同 id
  await rejected(db, 'extra_intake', { ...valid, id: 'INT-91' });
});

test('唯一鍵與檢查：extra_alerts', async (t) => {
  const db = await seeded(t);
  const valid: NewRow = {
    case_id: caseId, id: 'ALT-90', seq: 1, session_id: 's', occurred_at: 't', level: 'watch',
    title: 't', detail: 'd', rule: 'r', notified: 'n', resolution: 'x',
  };
  await rejected(db, 'extra_alerts', { ...valid, level: 'urgent' });
  await rejected(db, 'extra_alerts', { ...valid, case_id: 'NOPE' });
  await insert(db, 'extra_alerts', valid);
  await rejected(db, 'extra_alerts', { ...valid, id: 'ALT-91' });
});

test('唯一鍵與檢查：timeline_events', async (t) => {
  const db = await seeded(t);
  const valid: NewRow = {
    case_id: caseId, id: 'EVT-90', seq: 100, occurred_at: 't', actor: 'a', title: 't', detail: 'd',
  };
  await rejected(db, 'timeline_events', { ...valid, case_id: 'NOPE' });
  await insert(db, 'timeline_events', valid);
  // 同 seq、不同 id
  await rejected(db, 'timeline_events', { ...valid, id: 'EVT-91' });
});

test('唯一鍵與檢查：agent_log_entries', async (t) => {
  const db = await seeded(t);
  const valid: NewRow = {
    case_id: caseId, id: 'AG-90', seq: 100, occurred_at: 't', agent: 'care', kind: 'agent', title: 't', detail: 'd',
  };
  await rejected(db, 'agent_log_entries', { ...valid, agent: 'bogus' });
  await rejected(db, 'agent_log_entries', { ...valid, kind: 'bogus' });
  await rejected(db, 'agent_log_entries', { ...valid, case_id: 'NOPE' });
  await insert(db, 'agent_log_entries', valid);
  await rejected(db, 'agent_log_entries', { ...valid, id: 'AG-91' });
});

test('唯一鍵與檢查：care_tasks', async (t) => {
  const db = await seeded(t);
  const valid: NewRow = { case_id: caseId, id: 'CARE-001', status: 'pending', report: 'r', owner: 'o', due: 'd' };
  await rejected(db, 'care_tasks', { ...valid, status: 'bogus' });
  await rejected(db, 'care_tasks', { ...valid, case_id: 'NOPE' });
  await insert(db, 'care_tasks', valid);
});

test('唯一鍵與檢查：help_requests', async (t) => {
  const db = await seeded(t);
  const valid: NewRow = { case_id: caseId, status: 'notified', recipient: 'r' };
  await rejected(db, 'help_requests', { ...valid, status: 'bogus' });
  await rejected(db, 'help_requests', { ...valid, case_id: 'NOPE' });
  await insert(db, 'help_requests', valid);
});

test('唯一鍵與檢查：record_versions', async (t) => {
  const db = await seeded(t);
  const valid: NewRow = {
    case_id: caseId, id: 'v2', seq: 2, previous_id: 'v1', occurred_at: 't', actor: 'a', description: 'd',
    source_digest: 's', version_digest: 'v', previous_digest: 'p',
    care_id: null, care_status: null, care_report: null, care_owner: null, care_due: null,
  };
  await rejected(db, 'record_versions', { ...valid, case_id: 'NOPE' });
  // id 不等於 'v' || seq
  await rejected(db, 'record_versions', { ...valid, id: 'v9' });
  // care_* 只填一部分
  await rejected(db, 'record_versions', { ...valid, care_id: 'C' });
  // seq 2 卻沒有 previous_id 與 previous_digest
  await rejected(db, 'record_versions', { ...valid, previous_id: null, previous_digest: null });
  // 有 previous_id 卻沒有 previous_digest
  await rejected(db, 'record_versions', { ...valid, previous_digest: null });
  await insert(db, 'record_versions', valid);
  // 再寫同一列：撞的是主鍵 (case_id, id)。這張表 id 恆為 'v' || seq，同 seq 不同 id 會先被 id 的 check 擋下，
  // 所以 unique (case_id, seq) 在這張表無法獨立證明，由 id 的 check 與主鍵共同保證。
  await rejected(db, 'record_versions', valid);
});

test('saveDemo：集合比載入時短就拒絕寫回', async (t) => {
  const db = await seeded(t);
  const demo = await createDemo({ db, now });
  await demo.apply({ role: 'elder', action: 'report', note: '手環好像鬆了' });
  await assert.rejects(db.transaction(async (tx) => {
    await lockCase(tx, caseId);
    const loaded = await loadDemo(tx, caseId);
    loaded.state.timeline = loaded.state.timeline.slice(0, 1);
    await saveDemo(tx, caseId, loaded);
  }), /timeline/);
});

test('saveDemo：salt 與載入時不同就拒絕寫回', async (t) => {
  const db = await seeded(t);
  await assert.rejects(db.transaction(async (tx) => {
    await lockCase(tx, caseId);
    const loaded = await loadDemo(tx, caseId);
    loaded.state.salt = 'another-salt';
    await saveDemo(tx, caseId, loaded);
  }), /salt/);
});

test('saveDemo：sourceDigest 與載入時不同就拒絕寫回', async (t) => {
  const db = await seeded(t);
  await assert.rejects(db.transaction(async (tx) => {
    await lockCase(tx, caseId);
    const loaded = await loadDemo(tx, caseId);
    loaded.state.sourceDigest = 'another-digest';
    await saveDemo(tx, caseId, loaded);
  }), /sourceDigest/);
});

test('唯一鍵、檢查約束與 resetDemo：case_medications 與 medication_logs', async (t) => {
  const db = await seeded(t);
  const validMed: NewRow = {
    case_id: caseId, id: 'MED-90', seq: 90, name: '測試藥', generic_name: 'Test',
    category: 'other', category_label: '其他', dose: '1 mg', frequency: '每日 1 次',
    scheduled_times: '["08:00"]', indication: '測試', prescribed_by: '測試科',
    active: true, exercise_flags: '[]', exercise_guidance: '無', linked_indicators: '[]',
  };
  await rejected(db, 'case_medications', { ...validMed, category: 'invalid_cat' });
  await rejected(db, 'case_medications', { ...validMed, case_id: 'NOPE' });
  await insert(db, 'case_medications', validMed);
  // 同 seq 不同 id 觸發 unique (case_id, seq)
  await rejected(db, 'case_medications', { ...validMed, id: 'MED-91' });

  const validLog: NewRow = {
    case_id: caseId, id: 'MLOG-90', seq: 90, medication_id: 'MED-90',
    log_date: '2026-11-25', scheduled_time: '08:00', status: 'taken',
    logged_at: '2026-11-25T00:00:00.000Z', recorded_by: '測試者', note: null,
  };
  await rejected(db, 'medication_logs', { ...validLog, status: 'bogus' });
  await rejected(db, 'medication_logs', { ...validLog, medication_id: 'MED-NONE' });
  await insert(db, 'medication_logs', validLog);
  // 同 seq 不同 id
  await rejected(db, 'medication_logs', { ...validLog, id: 'MLOG-91', log_date: '2026-11-26' });
  // 同 (case_id, medication_id, log_date, scheduled_time) 重複打卡
  await rejected(db, 'medication_logs', { ...validLog, id: 'MLOG-92', seq: 92 });

  // on delete cascade：刪除父藥項連帶清除子服藥紀錄
  await db.query(`delete from case_medications where case_id = $1 and id = 'MED-90'`, [caseId]);
  const [rem] = await db.query<{ n: number }>(`select count(*)::int as n from medication_logs where case_id = $1 and medication_id = 'MED-90'`, [caseId]);
  assert.equal(rem.n, 0);

  // resetDemo 乾淨重置並維持 medications_seeded = true
  await db.transaction(async (tx) => {
    await lockCase(tx, caseId);
    await resetDemo(tx, caseId, initialState());
  });
  const reloaded = await loadDemo(db, caseId);
  assert.equal(reloaded.state.medications.length, 2);
  assert.equal(reloaded.state.medicationLogs.length, 14);
});
