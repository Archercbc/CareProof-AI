import assert from 'node:assert/strict';
import test from 'node:test';
import { listCareHandoffs, saveCareHandoff } from './care-handoff-store.js';
import { lockCase } from './cases.js';
import { openTestDb } from './testing.js';
import { seedCase, seedDemoCases } from '../setup/seed.js';

test('交班報告逐案保存，重送同一份報告不重複寫入', async (t) => {
  const db = await openTestDb(t);
  await seedCase(db, Date.now);
  await seedDemoCases(db, Date.now);
  const draft = {
    id: '690a31d9-89d1-4b27-8e93-4b6ce184c2fb',
    authorId: 'care',
    authorName: '林怡君',
    savedAt: '2026-12-12T04:30:00.000Z',
    note: '個案照護交班\nTSX-012 已登錄運動中止。',
  };
  const save = (report: typeof draft) => db.transaction(async (tx) => {
    await lockCase(tx, 'CP-001');
    return saveCareHandoff(tx, 'CP-001', report);
  });
  const report = await save(draft);
  assert.deepEqual(await save({ ...draft, savedAt: '2026-12-12T04:31:00.000Z' }), report);
  assert.deepEqual(await listCareHandoffs(db, 'CP-001'), [report]);
  assert.deepEqual(await listCareHandoffs(db, 'CP-002'), []);
  await assert.rejects(() => save({ ...draft, note: '不同報告' }), { status: 409 });
  await assert.rejects(() => save({ ...draft, authorId: 'care-b' }), { status: 409 });
});
