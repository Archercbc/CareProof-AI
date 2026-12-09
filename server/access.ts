import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import type { Account, DirectoryAccount, Invite, Link, RelationshipView, ShareDays } from '../shared/access.js';
import { DemoError } from './demo.js';

export const caseId = 'CP-001';
export const sessionLifetime = 8 * 60 * 60 * 1000;
const inviteLifetime = 15 * 60 * 1000;
const day = 24 * 60 * 60 * 1000;
const institution = 'CareProof 居家照護中心';

const owner: Account = { id: 'elder', username: 'elder', name: '王奶奶', role: 'elder', organization: null };
const directory: DirectoryAccount[] = [
  { id: 'family', username: 'family', name: '王雅君', role: 'family', organization: null,
    scopes: ['exercise-summary', 'care-status'] },
  { id: 'care', username: 'care', name: '林怡君', role: 'care', organization: institution,
    scopes: ['exercise-summary', 'care-workflow', 'care-history'] },
  { id: 'coach', username: 'coach', name: '陳信宇', role: 'coach', organization: institution,
    scopes: ['exercise-summary', 'exercise-detail'] },
  { id: 'medical', username: 'medical', name: '周映彤', role: 'medical', organization: institution,
    scopes: ['exercise-summary', 'exercise-detail', 'care-history', 'version-verify'] },
];

const fixtureHashes: Record<string, string> = {
  elder: 'b384b5ee025d3a2be7d0ddd9debd1f8dcb8824824a00fd8c96eadf6b2d07d408',
  family: '6c95fd90760de29059809c069749f5aa90c86c719ac962f6d0e6985f60d2137c',
  care: '305b5251c30e5878c7c19a6c795c27276a5539395ce51d95a0369211abbdd006',
  coach: '939a39cd3162c9f385c455d7971e3fc188c0e4c46df588989b35fe1e7599b553',
  medical: '67b2f51f98273ef5a52dec8884b1cb41ec87c8f3f214aedef20c4860b11bcaac',
  unknown: '06d23c7242fb505c553c8b2cb702f8c12600d5e65aa4628c631e701cbda60049',
};

const accounts = [owner, ...directory].map(({ id, username, name, role, organization }) =>
  ({ id, username, name, role, organization }));

type StoredInvite = Omit<Invite, 'code'> & { codeDigest: string };
type LoginSession = { account: Account; expiresAt: number };

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

async function verifyPassword(account: Account | undefined, password: string) {
  const fixtureId = account?.id ?? 'unknown';
  const salt = 'careproof-local-fixture-v1-' + fixtureId;
  const received = await new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 32, (error, key) => error ? reject(error) : resolve(key)));
  return timingSafeEqual(Buffer.from(fixtureHashes[fixtureId], 'hex'), received);
}

function makeLink(account: DirectoryAccount, now: number, days: ShareDays, notifications: boolean, linkedCaseId = caseId): Link {
  return {
    id: randomUUID(),
    account,
    caseId: linkedCaseId,
    scopes: [...account.scopes],
    grantedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + days * day).toISOString(),
    notifications: account.role === 'family' && notifications,
    status: 'active',
    revokedAt: null,
  };
}

export function requireOwner(account: Account) {
  if (account.id !== owner.id) throw new DemoError(403, '只有個案本人可以管理分享授權。');
}

export function createAccess(now: () => number, cases: { person: { id: string }; sharedWith: readonly string[] }[]) {
  const startedAt = now();
  const links = cases.flatMap(({ person, sharedWith }) => directory
    .filter((account) => sharedWith.includes(account.id))
    .map((account) => makeLink(account, startedAt, 30, false, person.id)));
  const invitations: StoredInvite[] = [];
  const sessions = new Map<string, LoginSession>();

  function linkStatus(link: Link): Link['status'] {
    if (link.revokedAt) return 'revoked';
    return Date.parse(link.expiresAt) <= now() ? 'expired' : 'active';
  }

  function inviteStatus(invite: StoredInvite): Invite['status'] {
    if (invite.status !== 'pending') return invite.status;
    return Date.parse(invite.expiresAt) <= now() ? 'expired' : 'pending';
  }

  function getDirectoryAccount(accountId: string) {
    return directory.find((account) => account.id === accountId
      && (account.role === 'family' || account.organization === institution));
  }

  function activeLink(accountId: string, selectedId = caseId) {
    if (!getDirectoryAccount(accountId)) return null;
    return links.find((link) => link.account.id === accountId && link.caseId === selectedId
      && linkStatus(link) === 'active') ?? null;
  }

  async function login(username: string, password: string) {
    const account = accounts.find((item) => item.username === username.toLowerCase());
    const valid = await verifyPassword(account, password);
    if (!account || !valid) throw new DemoError(401, '帳號或密碼不正確。');
    return startSession(account);
  }

  // 展示模式：已登入者可改用另一個角色的內建帳號，授權仍依該帳號的照護關係判定
  function loginAs(role: Account['role']) {
    const account = accounts.find((item) => item.role === role);
    if (!account) throw new DemoError(404, '找不到這個角色的展示帳號。');
    return startSession(account);
  }

  function startSession(account: Account) {
    const token = randomBytes(32).toString('hex');
    const time = now();
    for (const [key, item] of sessions) {
      if (item.expiresAt <= time) sessions.delete(key);
    }
    sessions.set(hash(token), { account, expiresAt: time + sessionLifetime });
    return { account, token };
  }

  function findSession(token: string | undefined) {
    if (!token) return null;
    const key = hash(token);
    const session = sessions.get(key);
    if (session && session.expiresAt > now()) return session.account;
    sessions.delete(key);
    return null;
  }

  function logout(token: string | undefined) {
    if (token) sessions.delete(hash(token));
  }

  function relationships(account: Account, selectedId = caseId, issued?: { id: string; code: string }): RelationshipView {
    const isOwner = account.id === owner.id && selectedId === caseId;
    return {
      links: links
        .filter((link) => link.caseId === selectedId && (isOwner || link.account.id === account.id))
        .map((link) => ({ ...link, status: linkStatus(link) })),
      directory: isOwner ? directory : [],
      invitations: isOwner ? invitations.map(({ codeDigest: _, ...invite }) => ({
        ...invite,
        status: inviteStatus({ ...invite, codeDigest: _ }),
        ...(issued?.id === invite.id ? { code: issued.code } : {}),
      })) : [],
    };
  }

  function issue(account: Account, targetId: string, days: ShareDays) {
    requireOwner(account);
    const recipient = getDirectoryAccount(targetId);
    if (!recipient) throw new DemoError(404, '這個帳號尚未列入個案的照護安排。');
    if (activeLink(targetId)) throw new DemoError(409, '這個帳號已有有效的個案授權。');
    const previous = invitations.find((item) => item.account.id === targetId && inviteStatus(item) === 'pending');
    if (previous) previous.status = 'revoked';
    const time = now();
    const id = randomUUID();
    const code = randomBytes(6).toString('hex').toUpperCase();
    invitations.unshift({
      id,
      account: recipient,
      caseId,
      days,
      issuedAt: new Date(time).toISOString(),
      expiresAt: new Date(time + inviteLifetime).toISOString(),
      status: 'pending',
      codeDigest: hash(code),
    });
    return relationships(account, caseId, { id, code });
  }

  function accept(account: Account, code: string, notifications: boolean) {
    const digest = hash(code);
    const invite = invitations.find((item) => item.codeDigest === digest);
    if (!invite) throw new DemoError(404, '找不到這組邀請碼。');
    const directoryAccount = getDirectoryAccount(account.id);
    if (invite.account.id !== account.id || invite.caseId !== caseId || !directoryAccount) {
      throw new DemoError(403, '這組邀請碼只限被邀請的帳號使用。');
    }
    if (inviteStatus(invite) !== 'pending' || activeLink(account.id)) {
      throw new DemoError(409, '這組邀請碼已使用、撤回或過期。');
    }
    invite.status = 'accepted';
    links.unshift(makeLink(directoryAccount, now(), invite.days, notifications));
    return relationships(account);
  }

  function revoke(account: Account, linkId: string) {
    requireOwner(account);
    const link = links.find((item) => item.id === linkId && item.caseId === caseId);
    if (link && linkStatus(link) === 'active') {
      link.revokedAt = new Date(now()).toISOString();
      return relationships(account);
    }
    const invite = invitations.find((item) => item.id === linkId && item.caseId === caseId);
    if (invite && inviteStatus(invite) === 'pending') {
      invite.status = 'revoked';
      return relationships(account);
    }
    throw new DemoError(404, '找不到可以撤回的分享授權或邀請。');
  }

  function setNotifications(account: Account, enabled: boolean) {
    const link = activeLink(account.id);
    if (account.role !== 'family' || !link) {
      throw new DemoError(403, '家屬可在個案分享授權有效時設定通知。');
    }
    link.notifications = enabled;
    return relationships(account);
  }

  return { login, loginAs, findSession, logout, relationships, activeLink, issue, accept, revoke, setNotifications };
}
