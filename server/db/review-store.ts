import type { Review } from '../../shared/access.js';
import type { Db } from './db.js';

/** order by seq desc。 */
export async function listReviews(db: Db, caseId: string): Promise<Review[]> {
  const found = await db.query<Record<string, unknown>>(
    'select * from reviews where case_id = $1 order by seq desc', [caseId]);
  return found.map((row): Review => ({
    id: row.id as string,
    versionId: row.version_id as string,
    author: {
      id: row.author_id as string,
      name: row.author_name as string,
      organization: row.author_organization as string | null,
    },
    recordedAt: row.recorded_at as string,
    note: row.note as string,
    ...(typeof row.version_digest === 'string' && row.version_digest ? { versionDigest: row.version_digest } : {}),
    ...(typeof row.session_count === 'number' ? { sessionCount: row.session_count } : {}),
    ...(typeof row.med_log_count === 'number' ? { medLogCount: row.med_log_count } : {}),
  }));
}

/** 單句 insert ... on conflict do nothing returning id；回傳 false 表示重複。要在已鎖個案的交易裡呼叫。 */
export async function addReview(tx: Db, caseId: string, review: Review): Promise<boolean> {
  const inserted = await tx.query(
    `insert into reviews
       (case_id, id, seq, version_id, author_id, author_name, author_organization, recorded_at, note,
        version_digest, session_count, med_log_count)
     select $1::text, $2::text, coalesce(max(seq), 0) + 1, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text,
       $9::text, $10::integer, $11::integer
     from reviews where case_id = $1::text
     on conflict (case_id, version_id, author_id, note) do nothing
     returning id`,
    [caseId, review.id, review.versionId, review.author.id, review.author.name, review.author.organization,
      review.recordedAt, review.note, review.versionDigest ?? '', review.sessionCount ?? 0, review.medLogCount ?? 0],
  );
  return inserted.length > 0;
}
