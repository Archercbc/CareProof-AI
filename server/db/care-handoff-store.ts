import type { CareHandoffReport } from '../../shared/careAgent.js';
import { DemoError } from '../demo.js';
import type { Db } from './db.js';

const fields = 'id, author_id as "authorId", author_name as "authorName", saved_at as "savedAt", note';

export async function listCareHandoffs(db: Db, caseId: string): Promise<CareHandoffReport[]> {
  return db.query<CareHandoffReport>(
    `select ${fields} from care_handoffs where case_id = $1 order by saved_at desc, id desc`, [caseId],
  );
}

/** 呼叫端須在持有個案鎖且確認最新照護授權後寫入。 */
export async function saveCareHandoff(tx: Db, caseId: string, report: CareHandoffReport): Promise<CareHandoffReport> {
  const [saved] = await tx.query<CareHandoffReport>(
    `insert into care_handoffs (case_id, id, author_id, author_name, saved_at, note)
     values ($1, $2, $3, $4, $5, $6) on conflict (case_id, id) do nothing returning ${fields}`,
    [caseId, report.id, report.authorId, report.authorName, report.savedAt, report.note],
  );
  if (saved) return saved;
  const [existing] = await tx.query<CareHandoffReport>(
    `select ${fields} from care_handoffs where case_id = $1 and id = $2`, [caseId, report.id],
  );
  if (existing?.authorId === report.authorId && existing.note === report.note) return existing;
  throw new DemoError(409, '此交班編號已有其他內容，請重開報告後再試。');
}
