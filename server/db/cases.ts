import type { Db } from './db.js';

/** 沒有就建，有就不動。只有實際建立名冊列的交易回傳 true。 */
export async function ensureCase(db: Db, caseId: string, createdAt: string): Promise<boolean> {
  const inserted = await db.query('insert into cases (id, created_at) values ($1, $2) on conflict (id) do nothing returning id',
    [caseId, createdAt]);
  return inserted.length > 0;
}

/** 每個寫入交易的第一句，把同一個個案的寫入串成一條。 */
export async function lockCase(tx: Db, caseId: string): Promise<void> {
  await tx.query('select id from cases where id = $1 for update', [caseId]);
}
