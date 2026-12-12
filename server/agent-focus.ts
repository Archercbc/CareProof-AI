import type { Account, Link } from '../shared/access.js';
import { availableAgentFocusTopics, type AgentFocusPreference, type AgentFocusTopic } from '../shared/agentFocus.js';
import { hasScope, type createAccess } from './access.js';
import { lockCase } from './db/cases.js';
import type { Db } from './db/db.js';
import { DemoError } from './demo.js';

type FocusContext = {
  caseId: string;
  account: Account;
  authUserId: string;
  owner: boolean;
  link: Link | null;
  access: Pick<Awaited<ReturnType<typeof createAccess>>, 'activeLinkIn'>;
};

function allowedTopics(account: Account, link: Link | null) {
  return availableAgentFocusTopics(account.role, {
    exercise: hasScope(link, 'exercise-summary'),
    care: hasScope(link, 'care-status'),
    versions: hasScope(link, 'version-verify'),
  });
}

function parseTopics(body: unknown, allowed: readonly AgentFocusTopic[]): AgentFocusTopic[] {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
    Object.keys(body).length !== 1 || !Object.hasOwn(body, 'topics')) {
    throw new DemoError(400, '請選擇要顯示的 Agent 重點。');
  }
  const { topics } = body as { topics: unknown };
  if (topics === null) return [];
  if (!Array.isArray(topics) || topics.length > allowed.length || new Set(topics).size !== topics.length ||
    !topics.every((topic) => allowed.includes(topic as AgentFocusTopic))) {
    throw new DemoError(400, '包含重複或目前無法選擇的 Agent 重點。');
  }
  return topics as AgentFocusTopic[];
}

export async function readAgentFocus(db: Db, { caseId, account, authUserId, link }: FocusContext): Promise<AgentFocusPreference> {
  const [saved] = await db.query<{ topics: AgentFocusTopic[] }>(
    `select f.topics from agent_focus_preferences f
     join profiles p on p.id = f.account_id and p.auth_user_id = f.auth_user_id and p.role = f.role
     where f.case_id = $1 and f.account_id = $2 and f.auth_user_id = $3::uuid and f.role = $4`,
    [caseId, account.id, authUserId, account.role]);
  const allowed = allowedTopics(account, link);
  const topics = saved?.topics.filter((topic) => allowed.includes(topic));
  return { topics: topics?.length ? topics : null };
}

export async function saveAgentFocus(db: Db, context: FocusContext, body: unknown): Promise<AgentFocusPreference> {
  const { caseId, account, authUserId, access, owner } = context;
  return db.transaction(async (tx) => {
    await lockCase(tx, caseId);
    const [profile] = await tx.query(
      'select id from profiles where id = $1 and auth_user_id = $2::uuid and role = $3 for share',
      [account.id, authUserId, account.role]);
    if (!profile) throw new DemoError(403, '帳號身分已變更，請重新登入。');
    const currentLink = owner ? null : await access.activeLinkIn(tx, account.id);
    if (!owner && !currentLink) throw new DemoError(403, '目前沒有這位長輩的有效分享授權。');

    const topics = parseTopics(body, allowedTopics(account, currentLink));
    if (!topics.length) {
      await tx.query(
        'delete from agent_focus_preferences where case_id = $1 and account_id = $2',
        [caseId, account.id]);
      return { topics: null };
    }
    await tx.query(
      `insert into agent_focus_preferences (case_id, account_id, auth_user_id, role, topics)
       values ($1, $2, $3::uuid, $4, $5::text[])
       on conflict (case_id, account_id) do update set auth_user_id = excluded.auth_user_id,
          role = excluded.role, topics = excluded.topics`,
      [caseId, account.id, authUserId, account.role, topics]);
    return { topics };
  });
}
