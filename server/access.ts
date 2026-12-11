import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Account, AccessScope, DirectoryAccount, Invite, Link, RelationshipView, ShareDays } from '../shared/access.js';
import { lockCase } from './db/cases.js';
import type { Db } from './db/db.js';
import {
  insertInvite, insertLink, listInvites, listLinks, listSharedCases, setInviteStatus, setLinkNotifications,
  setLinkRevoked, type StoredInvite,
} from './db/access-store.js';
import { findProfileByAuthUser, listProfiles, type Profile } from './db/profile-store.js';
import { caseRisk, DemoError } from './demo.js';
import { riskOrder } from '../shared/risk.js';
import type { CaseSummary } from '../shared/access.js';

export const defaultCaseId = 'CP-001';
const inviteLifetime = 15 * 60 * 1000;
const day = 24 * 60 * 60 * 1000;
const institution = 'CareProof 居家照護中心';

/** 只當種子資料：authUserId 是之後 seed 腳本在 Supabase Auth 建帳號用的固定 uuid。 */
export const demoProfiles: readonly Profile[] = [
  { id: 'elder', authUserId: '00000000-0000-4000-8000-000000000001', username: 'elder', name: '王奶奶',
    role: 'elder', organization: null, scopes: [] },
  { id: 'family', authUserId: '00000000-0000-4000-8000-000000000002', username: 'family', name: '王雅君',
    role: 'family', organization: null, scopes: ['exercise-summary', 'care-status'] },
  { id: 'care', authUserId: '00000000-0000-4000-8000-000000000003', username: 'care', name: '林怡君',
    role: 'care', organization: institution, scopes: ['exercise-summary', 'care-workflow', 'care-history'] },
  { id: 'coach', authUserId: '00000000-0000-4000-8000-000000000004', username: 'coach', name: '陳信宇',
    role: 'coach', organization: institution, scopes: ['exercise-summary', 'exercise-detail'] },
  { id: 'medical', authUserId: '00000000-0000-4000-8000-000000000005', username: 'medical', name: '周映彤',
    role: 'medical', organization: institution,
    scopes: ['exercise-summary', 'exercise-detail', 'care-history', 'version-verify'] },
  // 同一角色的第二位，讓不同長輩可以掛到不同人。展示登入仍用上面三位。
  { id: 'care-b', authUserId: '00000000-0000-4000-8000-000000000007', username: 'care-b', name: '高敏慈',
    role: 'care', organization: institution, scopes: ['exercise-summary', 'care-workflow', 'care-history'] },
  { id: 'coach-b', authUserId: '00000000-0000-4000-8000-000000000008', username: 'coach-b', name: '何品妍',
    role: 'coach', organization: institution, scopes: ['exercise-summary', 'exercise-detail'] },
  { id: 'medical-b', authUserId: '00000000-0000-4000-8000-000000000009', username: 'medical-b', name: '沈柏宇',
    role: 'medical', organization: institution,
    scopes: ['exercise-summary', 'exercise-detail', 'care-history', 'version-verify'] },
];

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

// 對外的帳號不帶 auth 使用者 id 與授權範圍
function toAccount({ id, username, name, role, organization }: Account): Account {
  return { id, username, name, role, organization };
}

function makeLink(
  account: DirectoryAccount, caseId: string, now: number, days: ShareDays, notifications: boolean,
): Link {
  return {
    id: randomUUID(),
    account,
    caseId,
    scopes: [...account.scopes],
    grantedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + days * day).toISOString(),
    notifications: account.role === 'family' && notifications,
    status: 'active',
    revokedAt: null,
  };
}

/** 示範登入的長輩本人是王奶奶，API 只允許她管理預設個案。 */
const ownerId = 'elder';

/** 帳號目錄：個案本人以外的帳號。每次操作都從資料庫讀（交易內用 tx），不留啟動時的快取。 */
async function readDirectory(db: Db) {
  const accounts: DirectoryAccount[] = (await listProfiles(db))
    .filter(({ id }) => id !== ownerId)
    .map((profile) => ({ ...toAccount(profile), scopes: profile.scopes }));
  return {
    accounts,
    find: (accountId: string) => accounts.find((account) => account.id === accountId),
    // 能被列入個案照護安排的帳號：家屬，或同機構的人員
    eligible: (accountId: string) => accounts.find((account) => account.id === accountId
      && (account.role === 'family' || account.organization === institution)),
  };
}

type Directory = Awaited<ReturnType<typeof readDirectory>>;

/** 連結有效且含這個 scope：交易外（requireCase 取到的連結）與交易內（hasScopeIn）用同一份判斷。 */
export function hasScope(link: Link | null, scope: AccessScope) {
  return link?.scopes.includes(scope) ?? false;
}

/** 首次建案時產生 30 天的具名授權。有給 accountIds 就只連那些帳號。 */
export async function initialLinks(db: Db, caseId: string, now: number, accountIds?: readonly string[]): Promise<Link[]> {
  const directory = await readDirectory(db);
  return directory.accounts
    .filter(({ id, role }) => accountIds ? accountIds.includes(id) : role !== 'medical')
    .map((account) => makeLink(account, caseId, now, 30, false));
}

export async function createAccess(db: Db, now: () => number, caseId = defaultCaseId) {
  // 啟動時不寫入任何資料：示範資料與帳號由 npm run db:seed 建立
  if (!(await listProfiles(db)).some(({ id }) => id === ownerId)) {
    throw new Error(`profiles 裡沒有個案本人（id = ${ownerId}）的帳號；請先執行 npm run db:seed。`);
  }

  function isOwner(account: Account) {
    return account.id === ownerId;
  }

  function requireOwner(account: Account) {
    if (!isOwner(account)) throw new DemoError(403, '只有個案本人可以管理分享授權。');
  }

  const mutate = <T>(fn: (tx: Db, links: Link[], invites: StoredInvite[], directory: Directory) => Promise<T>) =>
    db.transaction(async (tx) => {
      await lockCase(tx, caseId);
      const directory = await readDirectory(tx);
      return fn(tx, await listLinks(tx, caseId, directory.find), await listInvites(tx, caseId, directory.find), directory);
    });

  function linkStatus(link: Link): Link['status'] {
    if (link.revokedAt) return 'revoked';
    return Date.parse(link.expiresAt) <= now() ? 'expired' : 'active';
  }

  function inviteStatus(invite: StoredInvite): Invite['status'] {
    if (invite.status !== 'pending') return invite.status;
    return Date.parse(invite.expiresAt) <= now() ? 'expired' : 'pending';
  }

  function findActiveLink(links: Link[], directory: Directory, accountId: string) {
    if (!directory.eligible(accountId)) return null;
    return links.find((link) => link.account.id === accountId && link.caseId === caseId
      && linkStatus(link) === 'active') ?? null;
  }

  // 在別人已上鎖的交易裡查連結（傳 tx），和交易外（傳 db）共用同一份判斷
  async function activeLinkIn(conn: Db, accountId: string) {
    const directory = await readDirectory(conn);
    return findActiveLink(await listLinks(conn, caseId, directory.find), directory, accountId);
  }

  function activeLink(accountId: string) {
    return activeLinkIn(db, accountId);
  }

  async function authorizedCases(account: Account) {
    if (account.role === 'elder' || account.role === 'family') {
      throw new DemoError(403, '此個案名單僅提供照護專業人員查閱。');
    }
    const cards = await listSharedCases(db, account.id, institution, new Date(now()).toISOString());
    // 求助是否計入由 listSharedCases 依授權決定，沒有權限的角色看不到求助造成的等級變化
    const ranked: CaseSummary[] = await Promise.all(cards.map(async ({ exerciseDetail, ...card }) => {
      const { level, reasons } = await caseRisk(db, card.id, { pendingHelp: card.pendingHelp, exerciseDetail });
      return { ...card, risk: level, riskReasons: reasons };
    }));
    return ranked.sort((a, b) => riskOrder[a.risk] - riskOrder[b.risk]
      || Number(Boolean(b.pendingHelp)) - Number(Boolean(a.pendingHelp)) || a.id.localeCompare(b.id));
  }

  async function hasScopeIn(tx: Db, accountId: string, scope: AccessScope) {
    return hasScope(await activeLinkIn(tx, accountId), scope);
  }

  // 每次查資料庫，不用啟動時載入的清單：帳號被移除後，已簽發的 token 立刻對不到人
  async function accountForAuthUser(authUserId: string): Promise<Account | null> {
    const profile = await findProfileByAuthUser(db, authUserId);
    return profile && toAccount(profile);
  }

  function buildView(
    links: Link[], invitations: StoredInvite[], account: Account, directory: Directory,
    issued?: { id: string; code: string },
  ): RelationshipView {
    const owner = isOwner(account);
    return {
      links: links
        .filter((link) => owner || link.account.id === account.id)
        .map((link) => ({ ...link, status: linkStatus(link) })),
      directory: owner ? directory.accounts : [],
      invitations: owner ? invitations.map(({ codeDigest: _, ...invite }) => ({
        ...invite,
        status: inviteStatus({ ...invite, codeDigest: _ }),
        ...(issued?.id === invite.id ? { code: issued.code } : {}),
      })) : [],
    };
  }

  async function relationships(account: Account, issued?: { id: string; code: string }) {
    const directory = await readDirectory(db);
    return buildView(
      await listLinks(db, caseId, directory.find), await listInvites(db, caseId, directory.find), account, directory, issued,
    );
  }

  async function issue(account: Account, targetId: string, days: ShareDays) {
    requireOwner(account);
    return mutate(async (tx, links, invitations, directory) => {
      const recipient = directory.eligible(targetId);
      if (!recipient) throw new DemoError(404, '這個帳號尚未列入個案的照護安排。');
      if (findActiveLink(links, directory, targetId)) throw new DemoError(409, '這個帳號已有有效的個案授權。');
      const previous = invitations.find((item) => item.account.id === targetId && inviteStatus(item) === 'pending');
      if (previous) {
        await setInviteStatus(tx, caseId, previous.id, 'revoked');
        previous.status = 'revoked';
      }
      const time = now();
      const id = randomUUID();
      const code = randomBytes(6).toString('hex').toUpperCase();
      const created: StoredInvite = {
        id,
        account: recipient,
        caseId,
        days,
        issuedAt: new Date(time).toISOString(),
        expiresAt: new Date(time + inviteLifetime).toISOString(),
        status: 'pending',
        codeDigest: hash(code),
      };
      await insertInvite(tx, caseId, created);
      return buildView(links, [created, ...invitations], account, directory, { id, code });
    });
  }

  async function accept(account: Account, code: string, notifications: boolean) {
    const digest = hash(code);
    return mutate(async (tx, links, invitations, directory) => {
      const invite = invitations.find((item) => item.codeDigest === digest);
      if (!invite) throw new DemoError(404, '找不到這組邀請碼。');
      const directoryAccount = directory.eligible(account.id);
      if (invite.account.id !== account.id || invite.caseId !== caseId || !directoryAccount) {
        throw new DemoError(403, '這組邀請碼只限被邀請的帳號使用。');
      }
      if (inviteStatus(invite) !== 'pending' || findActiveLink(links, directory, account.id)) {
        throw new DemoError(409, '這組邀請碼已使用、撤回或過期。');
      }
      const created = makeLink(directoryAccount, caseId, now(), invite.days, notifications);
      await setInviteStatus(tx, caseId, invite.id, 'accepted');
      await insertLink(tx, caseId, created);
      invite.status = 'accepted';
      return buildView([created, ...links], invitations, account, directory);
    });
  }

  async function revoke(account: Account, linkId: string) {
    requireOwner(account);
    return mutate(async (tx, links, invitations, directory) => {
      const link = links.find((item) => item.id === linkId && item.caseId === caseId);
      if (link && linkStatus(link) === 'active') {
        link.revokedAt = new Date(now()).toISOString();
        await setLinkRevoked(tx, caseId, link.id, link.revokedAt);
        return buildView(links, invitations, account, directory);
      }
      const invite = invitations.find((item) => item.id === linkId && item.caseId === caseId);
      if (invite && inviteStatus(invite) === 'pending') {
        await setInviteStatus(tx, caseId, invite.id, 'revoked');
        invite.status = 'revoked';
        return buildView(links, invitations, account, directory);
      }
      throw new DemoError(404, '找不到可以撤回的分享授權或邀請。');
    });
  }

  async function setNotifications(account: Account, enabled: boolean) {
    return mutate(async (tx, links, invitations, directory) => {
      const link = findActiveLink(links, directory, account.id);
      if (account.role !== 'family' || !link) {
        throw new DemoError(403, '家屬可在個案分享授權有效時設定通知。');
      }
      await setLinkNotifications(tx, caseId, link.id, enabled);
      link.notifications = enabled;
      return buildView(links, invitations, account, directory);
    });
  }

  return { accountForAuthUser, authorizedCases, isOwner, requireOwner, relationships, activeLink, activeLinkIn, hasScopeIn, issue, accept, revoke, setNotifications };
}
