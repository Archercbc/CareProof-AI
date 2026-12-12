import type { Account, Link } from '../shared/access.js';
import {
  encouragementLimits, endOfWeek, evaluateEncouragement, lastCompletedWeek, mondayOf,
  type EncouragementEvent, type EncouragementRule, type EncouragementView,
} from '../shared/encouragement.js';
import { createAccess, defaultCaseId, hasScope } from './access.js';
import { lockCase } from './db/cases.js';
import type { Db } from './db/db.js';
import { loadDemo } from './db/demo-store.js';
import { DemoError, snapshot, storedCaseSeed } from './demo.js';
import { readPushUsers } from './push-auth.js';

type StoredRule = EncouragementRule & {
  configuredBy: string;
  authUserId: string;
  authCreatedUs: string;
  linkId: string;
  configuredAt: Date;
};

type EventRow = Omit<EncouragementEvent, 'createdAt'> & { createdAt: Date };

const eventFields = `week_start::text as "weekStart", (week_start + 6)::text as "weekEnd",
  kind, created_at as "createdAt", message`;

const nudge = '謝謝你持續記錄運動。想動一動時，可以先看看照護團隊給你的計畫，再照原本的安排進行。';
const denied = () => new DemoError(403, '目前帳號沒有設定這位長輩運動提醒的權限。');

export function canManageEncouragement(account: Account, link: Link | null): boolean {
  if (!link || link.account.id !== account.id || link.status !== 'active' || link.revokedAt
    || !hasScope(link, 'exercise-summary')) return false;
  if (account.role === 'care') return hasScope(link, 'care-workflow');
  if (account.role === 'coach') return hasScope(link, 'exercise-detail');
  return account.role === 'medical' && (hasScope(link, 'exercise-detail') || hasScope(link, 'version-verify'));
}

export function parseEncouragementRule(input: unknown): EncouragementRule {
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const { enabled, minWeeklySessions, maxWeeklyMinutes } = body;
  if (typeof enabled !== 'boolean') throw new DemoError(400, '請選擇是否啟用自動提醒。');
  if (typeof minWeeklySessions !== 'number' || !Number.isInteger(minWeeklySessions)
    || minWeeklySessions < 1 || minWeeklySessions > encouragementLimits.sessions) {
    throw new DemoError(400, `每週最低場次請填 1 到 ${encouragementLimits.sessions} 的整數。`);
  }
  if (typeof maxWeeklyMinutes !== 'number' || !Number.isInteger(maxWeeklyMinutes)
    || maxWeeklyMinutes < 1 || maxWeeklyMinutes > encouragementLimits.minutes) {
    throw new DemoError(400, `每週分鐘門檻請填 1 到 ${encouragementLimits.minutes} 的整數。`);
  }
  return { enabled, minWeeklySessions, maxWeeklyMinutes };
}

async function storedRule(db: Db, caseId: string): Promise<StoredRule | undefined> {
  const [row] = await db.query<StoredRule>(`select enabled, min_weekly_sessions as "minWeeklySessions",
    max_weekly_minutes as "maxWeeklyMinutes", configured_by as "configuredBy",
    configured_auth_user_id::text as "authUserId", configured_auth_created_us::text as "authCreatedUs",
    configured_link_id as "linkId", configured_at as "configuredAt"
    from careproof_notify.encouragement_rules where case_id = $1`, [caseId]);
  return row;
}

async function ownerAuthId(db: Db, caseId: string): Promise<string | undefined> {
  if (caseId !== defaultCaseId) return undefined;
  // 現有產品只為預設個案綁定了長輩本人登入。
  const [profile] = await db.query<{ authUserId: string }>(
    `select auth_user_id::text as "authUserId" from profiles where id = 'elder' and role = 'elder'`,
  );
  return profile?.authUserId;
}

async function activity(db: Db, caseId: string) {
  return snapshot((await loadDemo(db, caseId)).state, await storedCaseSeed(db, caseId));
}

function publicEvent({ createdAt, ...event }: EventRow): EncouragementEvent {
  return { ...event, createdAt: new Date(createdAt).toISOString() };
}

export async function readEncouragement(
  db: Db, caseId: string, now: number, canEdit: boolean, mayReviewSafety = false,
): Promise<EncouragementView> {
  const stored = await storedRule(db, caseId);
  const rule = stored
    ? { enabled: stored.enabled, minWeeklySessions: stored.minWeeklySessions, maxWeeklyMinutes: stored.maxWeeklyMinutes }
    : null;
  const [rows, elderAuth] = await Promise.all([
    db.query<EventRow>(`select ${eventFields} from careproof_notify.encouragement_events
      where case_id = $1 order by created_at desc, kind limit 12`, [caseId]),
    ownerAuthId(db, caseId),
  ]);
  const info = { rule, canEdit, events: rows.map(publicEvent), hasElderAccount: Boolean(elderAuth) };
  if (!rule) return { ...info, latest: null, preview: null };
  const state = await activity(db, caseId);
  const week = lastCompletedWeek(now);
  const options = { reviewSafety: mayReviewSafety };
  const latest = evaluateEncouragement(state, rule, week, now, options);
  const historical = state.sessions.reduce((date, session) =>
    session.date < week && session.date > date ? session.date : date, '');
  const previewWeek = historical && mondayOf(historical);
  const preview = previewWeek ? evaluateEncouragement(state, rule, previewWeek, endOfWeek(previewWeek), options) : null;
  return { ...info, latest, preview };
}

async function currentAccess(tx: Db, caseId: string, profileId: string, authUserId: string, now: number) {
  const [profile] = await tx.query<{ id: string }>(
    'select id from profiles where id = $1 and auth_user_id = $2::uuid for share', [profileId, authUserId],
  );
  if (!profile) return null;
  const access = await createAccess(tx, () => now, caseId);
  const link = await access.activeLinkIn(tx, profileId);
  return link && canManageEncouragement(link.account, link) ? link : null;
}

export async function saveEncouragement(
  db: Db, caseId: string, account: Account, authUserId: string, rule: EncouragementRule, now: number, authDb: Db = db,
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockCase(tx, caseId);
    const link = await currentAccess(tx, caseId, account.id, authUserId, now);
    if (!link || link.account.role !== account.role) throw denied();
    const users = await readPushUsers(authDb === db ? tx : authDb, [authUserId]).catch(() => {
      throw new DemoError(503, '暫時無法確認照護帳號，請稍後再試。');
    });
    const authCreatedUs = users.get(authUserId);
    if (!authCreatedUs) throw denied();

    // 相同設定重送時保留原始生效時間，避免把本週已排定的評估改到下週。
    const prior = await storedRule(tx, caseId);
    if (prior?.enabled === rule.enabled && prior.minWeeklySessions === rule.minWeeklySessions
      && prior.maxWeeklyMinutes === rule.maxWeeklyMinutes && prior.configuredBy === account.id
      && prior.linkId === link.id && prior.authUserId === authUserId && prior.authCreatedUs === authCreatedUs) return;
    await tx.query(`insert into careproof_notify.encouragement_rules (
        case_id, enabled, min_weekly_sessions, max_weekly_minutes, configured_by,
        configured_auth_user_id, configured_auth_created_us, configured_link_id, configured_at
      ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      on conflict (case_id) do update set enabled = excluded.enabled, min_weekly_sessions = excluded.min_weekly_sessions,
        max_weekly_minutes = excluded.max_weekly_minutes, configured_by = excluded.configured_by,
        configured_auth_user_id = excluded.configured_auth_user_id, configured_auth_created_us = excluded.configured_auth_created_us,
        configured_link_id = excluded.configured_link_id, configured_at = excluded.configured_at`,
    [caseId, rule.enabled, rule.minWeeklySessions, rule.maxWeeklyMinutes, account.id,
      authUserId, authCreatedUs, link.id, new Date(now).toISOString()]);
  });
}

export async function listEncouragement(db: Db, caseId: string, authUserId: string, authDb: Db = db): Promise<EncouragementEvent[]> {
  if (await ownerAuthId(db, caseId) !== authUserId) return [];
  const users = await readPushUsers(authDb, [authUserId]).catch(() => null);
  const authCreatedUs = users?.get(authUserId);
  if (!authCreatedUs) return [];
  const rows = await db.query<EventRow>(`select ${eventFields} from careproof_notify.encouragement_events
    where case_id = $1 and recipient_auth_user_id = $2 and recipient_auth_created_us = $3
    order by created_at desc limit 12`, [caseId, authUserId, authCreatedUs]);
  return rows.map(publicEvent);
}

export async function runEncouragement(db: Db, now: number, authDb: Db = db): Promise<number> {
  const week = lastCompletedWeek(now);
  const end = endOfWeek(week);
  const active = await db.query<{ caseId: string }>(`select case_id as "caseId"
    from careproof_notify.encouragement_rules where enabled and configured_at < $1 order by case_id`, [new Date(end).toISOString()]);
  let created = 0;
  const failures: Error[] = [];
  for (const { caseId } of active) {
    try {
      created += await db.transaction(async (tx) => {
        await lockCase(tx, caseId);
        const rule = await storedRule(tx, caseId);
        if (!rule?.enabled || new Date(rule.configuredAt).getTime() >= end) return 0;
        const link = await currentAccess(tx, caseId, rule.configuredBy, rule.authUserId, now);
        if (link?.id !== rule.linkId) return 0;
        const current = await activity(tx, caseId);
        const observed = evaluateEncouragement(current, rule, week, now);
        if (observed.status !== 'above-plan' && observed.status !== 'below-plan') return 0;
        const elderId = observed.status === 'below-plan' ? await ownerAuthId(tx, caseId) : undefined;
        const users = await readPushUsers(authDb === db ? tx : authDb, elderId ? [rule.authUserId, elderId] : [rule.authUserId]);
        if (users.get(rule.authUserId) !== rule.authCreatedUs) return 0;
        const elderCreatedUs = elderId && users.get(elderId);
        const recipient = elderCreatedUs ? elderId : null;
        const kind = recipient ? 'encouragement' : observed.status;
        const message = recipient ? nudge : kind === 'above-plan'
          ? `上一週記錄 ${observed.minutes} 分鐘，超出這個案子設定的 ${rule.maxWeeklyMinutes} 分鐘，請照護團隊確認紀錄與安排。`
          : `上一週有 ${observed.sessions} 次運動紀錄，低於設定的 ${rule.minWeeklySessions} 次，請照護團隊了解近況。`;
        const inserted = await tx.query(`insert into careproof_notify.encouragement_events
          (case_id, week_start, kind, created_at, message, recipient_auth_user_id, recipient_auth_created_us)
          values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing returning week_start`,
        [caseId, week, kind, new Date(now).toISOString(), message, recipient, elderCreatedUs || null]);
        return inserted.length;
      });
    } catch (error) {
      failures.push(new Error(`無法評估個案 ${caseId} 的運動提醒`, { cause: error }));
    }
  }
  if (failures.length) throw new AggregateError(failures, `${failures.length} 位個案的運動提醒評估失敗`);
  return created;
}
