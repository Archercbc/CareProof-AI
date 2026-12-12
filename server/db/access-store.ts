import type { CaseSummary, DirectoryAccount, Invite, Link, ShareDays } from '../../shared/access.js';
import { ensureCase } from './cases.js';
import type { Db } from './db.js';

export type StoredInvite = Omit<Invite, 'code'> & { codeDigest: string };
export type ResolveAccount = (accountId: string) => DirectoryAccount | undefined;
// 資料庫只負責授權與求助欄位；風險等級由上層依場次計算
export type CaseCard = Omit<CaseSummary, 'risk' | 'riskReasons'>;

export async function listSharedCases(db: Db, accountId: string, institution: string, at: string) {
  // 和 findActiveLink 一樣，每案只採用最新一筆有效授權。
  const rows = await db.query<CaseCard & { pending_help: boolean; exercise_detail: boolean; exercise_summary: boolean }>(
    `with active_links as (
       select distinct on (l.case_id) l.case_id, l.scopes, p.role
       from access_links l join profiles p on p.id = l.account_id
       where p.id = $1 and p.organization = $2
         and p.role in ('care', 'coach', 'medical') and l.revoked_at is null
         and l.expires_at::timestamptz > $3::timestamptz
       order by l.case_id, l.seq desc
     )
     select c.id, c.name, c.age, h.case_id is not null as pending_help,
       'exercise-detail' = any(l.scopes) as exercise_detail,
       'exercise-summary' = any(l.scopes) as exercise_summary
     from cases c join case_state s on s.case_id = c.id
     join active_links l on l.case_id = c.id
     left join help_requests h on h.case_id = c.id and h.status = 'notified'
       and l.role = 'care' and 'care-workflow' = any(l.scopes)
     where c.name is not null and c.age is not null
     order by pending_help desc, c.id`,
    [accountId, institution, at],
  );
  return rows.map(({ pending_help, exercise_detail, exercise_summary, ...card }) => ({
    ...card,
    ...(pending_help ? { pendingHelp: true as const } : {}),
    exerciseDetail: exercise_detail,
    exerciseSummary: exercise_summary,
  }));
}

type Row = Record<string, unknown>;

const insertLinkSql = `insert into access_links
  (case_id, id, seq, account_id, scopes, granted_at, expires_at, notifications, revoked_at)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`;

function linkParams(caseId: string, link: Link, seq: number) {
  return [caseId, link.id, seq, link.account.id, link.scopes, link.grantedAt, link.expiresAt,
    link.notifications, link.revokedAt];
}

/** access_seed 認領；搶到才寫入 make() 的 links（依陣列順序，seq = 長度 - i）。回傳是否真的寫了。 */
export async function seedAccess(db: Db, caseId: string, createdAt: string, make: () => Link[]): Promise<boolean> {
  return db.transaction(async (tx) => {
    await ensureCase(tx, caseId, createdAt);
    return seedAccessIn(tx, caseId, createdAt, make);
  });
}

/** 在已確保個案存在的交易內認領並寫入初始授權。 */
export async function seedAccessIn(
  tx: Db, caseId: string, createdAt: string, make: () => Link[] | Promise<Link[]>,
): Promise<boolean> {
  const claimed = await tx.query(
    'insert into access_seed (case_id, seeded_at) values ($1, $2) on conflict do nothing returning case_id',
    [caseId, createdAt],
  );
  if (claimed.length === 0) return false;
  const links = await make();
  for (const [index, link] of links.entries()) {
    await tx.query(insertLinkSql, linkParams(caseId, link, links.length - index));
  }
  return true;
}

/** order by seq desc。account 由 resolve 還原；status 欄先填 'active'，由呼叫端的 linkStatus 推導。 */
export async function listLinks(db: Db, caseId: string, resolve: ResolveAccount): Promise<Link[]> {
  const found = await db.query<Row>('select * from access_links where case_id = $1 order by seq desc', [caseId]);
  return found.flatMap((row): Link[] => {
    const account = resolve(row.account_id as string);
    if (!account) return [];
    return [{
      id: row.id as string,
      account,
      caseId: row.case_id as string,
      scopes: row.scopes as Link['scopes'],
      grantedAt: row.granted_at as string,
      expiresAt: row.expires_at as string,
      notifications: row.notifications as boolean,
      status: 'active',
      revokedAt: row.revoked_at as string | null,
    }];
  });
}

export async function listInvites(db: Db, caseId: string, resolve: ResolveAccount): Promise<StoredInvite[]> {
  const found = await db.query<Row>('select * from access_invitations where case_id = $1 order by seq desc', [caseId]);
  return found.flatMap((row): StoredInvite[] => {
    const account = resolve(row.account_id as string);
    // 舊資料若含本人或無法解析的接收人，該邀請不可使用，也不應阻斷其他人的撤權。
    if (!account) return [];
    return [{
      id: row.id as string,
      account,
      caseId: row.case_id as string,
      days: row.days as ShareDays,
      issuedAt: row.issued_at as string,
      expiresAt: row.expires_at as string,
      status: row.status as StoredInvite['status'],
      codeDigest: row.code_digest as string,
    }];
  });
}

// seq = coalesce(max(seq), 0) + 1，單句 insert
export async function insertLink(tx: Db, caseId: string, link: Link): Promise<void> {
  await tx.query(
    `insert into access_links
       (case_id, id, seq, account_id, scopes, granted_at, expires_at, notifications, revoked_at)
     select $1::text, $2::text, coalesce(max(seq), 0) + 1, $3::text, $4::text[], $5::text, $6::text, $7::boolean, $8::text
     from access_links where case_id = $1::text`,
    [caseId, link.id, link.account.id, link.scopes, link.grantedAt, link.expiresAt, link.notifications, link.revokedAt],
  );
}

export async function setLinkRevoked(tx: Db, caseId: string, linkId: string, revokedAt: string) {
  const rows = await tx.query('update access_links set revoked_at = $3 where case_id = $1 and id = $2 returning id',
    [caseId, linkId, revokedAt]);
  return rows.length === 1;
}

export async function setLinkNotifications(tx: Db, caseId: string, linkId: string, enabled: boolean) {
  const rows = await tx.query('update access_links set notifications = $3 where case_id = $1 and id = $2 returning id',
    [caseId, linkId, enabled]);
  return rows.length === 1;
}

export async function setLinkScopes(tx: Db, caseId: string, link: Link) {
  const rows = await tx.query('update access_links set scopes = $3 where case_id = $1 and id = $2 returning id',
    [caseId, link.id, link.scopes]);
  return rows.length === 1;
}

export async function insertInvite(tx: Db, caseId: string, invite: StoredInvite): Promise<void> {
  await tx.query(
    `insert into access_invitations
       (case_id, id, seq, account_id, days, issued_at, expires_at, status, code_digest)
     select $1::text, $2::text, coalesce(max(seq), 0) + 1, $3::text, $4::integer, $5::text, $6::text, $7::text, $8::text
     from access_invitations where case_id = $1::text`,
    [caseId, invite.id, invite.account.id, invite.days, invite.issuedAt, invite.expiresAt, invite.status,
      invite.codeDigest],
  );
}

export async function setInviteStatus(
  tx: Db, caseId: string, inviteId: string, status: 'pending' | 'accepted' | 'revoked',
): Promise<void> {
  await tx.query('update access_invitations set status = $3 where case_id = $1 and id = $2', [caseId, inviteId, status]);
}
