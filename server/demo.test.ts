import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Account, AuthSession, AuthorizedSnapshot, CaseSummary, ChatResult, RelationshipView, ShareDays } from '../shared/access.js';
import type { ActionRequest, ApiError, Role, VerifyMode, VerifyResult } from '../shared/demo.js';
import type { Reminder } from '../shared/reminders.js';
import { createAccess, demoProfiles } from './access.js';
import { createApp } from './app.js';
import type { Authenticator } from './auth.js';
import { lockCase } from './db/cases.js';
import type { Db } from './db/db.js';
import { createDemo, initialState, seedForCase, snapshot } from './demo.js';
import { once, type Slot } from './host.js';
import { openTestDb, seedPushUsers } from './db/testing.js';
import { seedCase, seedDemoCases } from './setup/seed.js';

const onlyPostgres = { skip: process.env.TEST_DATABASE_URL ? false : '沒有 TEST_DATABASE_URL，PGlite 單連線下沒有意義' };

const note = '手環好像鬆了';
const day = 24 * 60 * 60 * 1000;

function authUserOf(role: Role) {
  const profile = demoProfiles.find((item) => item.role === role);
  assert(profile);
  return profile.authUserId;
}

/** 假的驗證服務：token 形如 test:<authUserId>，其他字串回 null；failing 打開時像 JWKS 連不上一樣丟錯。 */
function fakeAuthenticator() {
  const control = { failing: false };
  const authenticator: Authenticator = {
    async verify(token) {
      if (control.failing) throw new Error('JWKS 連不上');
      const userId = /^test:(.+)$/.exec(token)?.[1];
      return userId ? { userId } : null;
    },
  };
  return { authenticator, control };
}

const bearer = (token: string) => ({ Authorization: 'Bearer ' + token });

async function fixture(t: TestContext, now?: () => number, db?: Db, push?: Parameters<typeof createApp>[0]['push']) {
  const store = db ?? await openTestDb(t);
  // 後端啟動不再種子：先照 npm run db:seed 的方式種子（已有就不動）
  await seedCase(store, now ?? Date.now);
  if (!push && !(await store.query("select 1 where to_regclass('auth.users') is not null")).length) {
    await seedPushUsers(store);
  }
  const { authenticator, control } = fakeAuthenticator();
  const app = await createApp({ db: store, authenticator, now, push });
  // 沒有 HTTP server 可關；留著讓「關掉再重建」的測試維持原本的寫法
  const stop = async () => {};

  // 直接呼叫 handle；Host 預設 127.0.0.1（Node 的 Request 不會自己帶）
  function send(path: string, init: RequestInit = {}) {
    const headers = new Headers({ Host: '127.0.0.1' });
    new Headers(init.headers).forEach((value, name) => headers.set(name, value));
    return app.handle(new Request('http://127.0.0.1/api' + path, { ...init, headers }));
  }

  async function raw(path: string, body?: unknown, extra: Record<string, string> = {}) {
    const headers = new Headers(extra);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return send(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: JSON.stringify(body),
    });
  }

  async function json<T>(path: string, body?: unknown, status = 200, extra: Record<string, string> = {}): Promise<T> {
    const response = await raw(path, body, extra);
    assert.equal(response.status, status, path + ' HTTP 狀態');
    return await response.json() as T;
  }

  async function login(role: Role) {
    const headers = bearer('test:' + authUserOf(role));
    const { account } = await json<AuthSession>('/auth/session', undefined, 200, headers);
    assert(account);
    assert.equal(account.role, role);
    return {
      account: account as Account,
      request: <T>(path: string, body?: unknown, status = 200) => json<T>(path, body, status, headers),
      snapshot: () => json<AuthorizedSnapshot>('/demo', undefined, 200, headers),
      relationships: () => json<RelationshipView>('/relationships', undefined, 200, headers),
      action: (body: ActionRequest) => json<AuthorizedSnapshot>('/actions', body, 200, headers),
      verify: (versionId: string, mode: VerifyMode) =>
        json<VerifyResult>('/verify', { role, versionId, mode }, 200, headers),
    };
  }

  return { app, send, raw, json, login, db: store, stop, auth: control };
}

type Client = Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>['login']>>;

async function rosterFixture(t: TestContext, now = Date.now) {
  const api = await fixture(t, now);
  await seedDemoCases(api.db, now);
  return api;
}

async function caseCards(client: Client) {
  const { cases } = await client.request<{ cases: CaseSummary[] }>('/cases');
  return cases;
}

async function caseIds(client: Client) {
  return (await caseCards(client)).map((item) => item.id);
}

async function invite(elder: Client, accountId: string, days: ShareDays = 7) {
  const relationships = await elder.request<RelationshipView>('/relationships/invite', { accountId, days });
  const created = relationships.invitations.find(({ code }) => code);
  assert(created?.code);
  return { ...created, code: created.code };
}

async function connect(elder: Client, other: Client, notifications = false) {
  const { code } = await invite(elder, other.account.id);
  return other.request<RelationshipView>('/relationships/accept', { code, notifications });
}

// 種子已把醫療人員掛上王奶奶；要重測邀請時先撤回這筆
async function revokeActive(elder: Client, accountId: string) {
  const link = (await elder.relationships()).links.find((item) => item.account.id === accountId && item.status === 'active');
  assert(link);
  await elder.request('/relationships/revoke', { linkId: link.id });
}

test('沒帶 token、格式不對、token 無效、token 有效但 profiles 沒有這個人，都拿不到帳號也讀不到個案；有效 token 拿到對的帳號', async (t) => {
  const api = await fixture(t);
  const elderToken = 'test:' + authUserOf('elder');
  const rejected: Record<string, Record<string, string>> = {
    '沒有標頭': {},
    '不是 Bearer': { Authorization: 'Basic ' + elderToken },
    '只有 Bearer': { Authorization: 'Bearer' },
    '兩個空白': { Authorization: 'Bearer  ' + elderToken },
    '沒有 Bearer 前綴': { Authorization: elderToken },
    '後面多一段': { Authorization: `Bearer ${elderToken} extra` },
    'token 無效': { Authorization: 'Bearer garbage' },
    'uuid 不在 profiles': { Authorization: 'Bearer test:00000000-0000-4000-8000-0000000000ff' },
    '不是 uuid 格式': { Authorization: 'Bearer test:not-a-uuid' },
    '只有 Cookie': { Cookie: 'careproof_session=' + 'a'.repeat(64) },
  };
  for (const [label, headers] of Object.entries(rejected)) {
    const session = await api.raw('/auth/session', undefined, headers);
    assert.equal(session.status, 200, label);
    assert.deepEqual(await session.json(), { account: null } satisfies AuthSession, label);
    const demo = await api.raw('/demo', undefined, headers);
    assert.equal(demo.status, 401, label);
    assert.equal((await demo.json() as ApiError).error, '請先登入。', label);
  }
  // token 放在 query string 不算
  await api.json<ApiError>('/demo?access_token=' + encodeURIComponent(elderToken), undefined, 401);
  await api.json<ApiError>('/actions', { role: 'elder', action: 'help' }, 401);

  // 對照：有效 token 拿到對的帳號；Bearer 不分大小寫
  for (const role of ['elder', 'family', 'care', 'coach', 'medical'] as const) {
    const client = await api.login(role);
    assert.equal(client.account.id, role);
    assert.deepEqual(Object.keys(client.account).sort(), ['id', 'name', 'organization', 'role', 'username']);
  }
  const lower = await api.json<AuthSession>('/auth/session', undefined, 200, { Authorization: 'bearer ' + elderToken });
  assert.equal(lower.account?.id, 'elder');
  assert.equal((await (await api.login('elder')).snapshot()).sessions.length, 24);
});

test('每個需要登入的端點不帶 token 都回 401，資料庫沒有被寫入', async (t) => {
  const api = await fixture(t);
  const tables = ['access_links', 'access_invitations', 'exercise_sessions', 'timeline_events', 'reviews', 'care_tasks', 'help_requests', 'medication_logs'];
  const snapshotOfDb = async () => [
    ...await Promise.all(tables.map((table) => count(api.db, table))),
    (await api.db.query<{ n: number }>('select count(*) as n from access_links where revoked_at is not null'))[0].n,
    (await api.db.query<{ n: number }>('select count(*) as n from access_links where notifications'))[0].n,
  ];
  const before = await snapshotOfDb();
  const calls: [string, unknown?][] = [
    ['/family/reminders'],
    ['/family/reminders', { reminders: [] }],
    ['/relationships/reminders', { linkId: 'x', enabled: true }],
    ['/reminders'],
    ['/reminders', { reminders: [] }],
    ['/reminders/subscribe', {}],
    ['/reminders/unsubscribe', {}],
    ['/reminders/status', {}],
    ['/reminders/test', {}],
    ['/cases'],
    ['/relationships'],
    ['/relationships/invite', { accountId: 'medical', days: 7 }],
    ['/relationships/accept', { code: 'ABCDEF123456' }],
    ['/relationships/revoke', { linkId: 'x' }],
    ['/relationships/notifications', { enabled: true }],
    ['/demo'],
    ['/sessions', { entries: [loggedDraft] }],
    ['/actions', { role: 'elder', action: 'report', note }],
    ['/verify', { role: 'medical', versionId: 'v1', mode: 'original' }],
    ['/reviews', { versionId: 'v1', note: '已查閱' }],
    ['/chat', { message: '你好' }],
    ['/clinical-brief'],
    ['/clinical-brief/run', {}],
    ['/clinical-agent', { action: 'summary' }],
    ['/medication-logs', { medicationId: 'MED-01', date: '2026-11-20', scheduledTime: '08:00', status: 'taken' }],
  ];
  for (const [path, body] of calls) {
    await api.json<ApiError>(path, body, 401);
    await api.json<ApiError>(path, body, 401, bearer('garbage'));
  }
  assert.deepEqual(await snapshotOfDb(), before);
});

test('家屬協助提醒與長輩共用同一份時程，保留衝突檢查且不開放裝置管理', async (t) => {
  const api = await fixture(t);
  const family = await api.login('family');
  const elder = await api.login('elder');
  const path = '/family/reminders';
  const initial = await elder.request<{ reminders: Reminder[] }>('/reminders');
  assert.deepEqual(await family.request(path), { reminders: initial.reminders });
  const schedule = [{ kind: 'water', time: '09:25' }, { kind: 'medication', time: '13:15' }, { kind: 'exercise', time: '16:00' }];
  await family.request(path, { previous: initial.reminders, reminders: [schedule[0], schedule[0]] }, 400);
  await family.request(path, { previous: initial.reminders, reminders: [{ kind: 'water', time: '25:00' }] }, 400);
  const saved = await family.request(path, { previous: initial.reminders, reminders: schedule });
  assert.deepEqual(saved, { reminders: schedule });
  assert.deepEqual(await elder.request('/reminders'), { reminders: schedule, publicKey: null });
  assert.match((await elder.request<ChatResult>('/chat', { message: '我的提醒' })).reply, /13:15 吃藥/);
  await elder.request('/reminders', { previous: initial.reminders, reminders: [] }, 409);
  await elder.request('/reminders', { previous: schedule, reminders: [] });
  await family.request(path, { previous: schedule, reminders: initial.reminders }, 409);
  assert.deepEqual(await family.request(path), { reminders: [] });
  for (const endpoint of ['status', 'test', 'subscribe', 'unsubscribe']) {
    await family.request('/reminders/' + endpoint, {}, 403);
  }
  for (const role of ['elder', 'care', 'coach', 'medical'] as const) {
    const client = await api.login(role);
    await client.request(path, undefined, 403);
    await client.request(path, { previous: [], reminders: schedule }, 403);
  }
  for (const query of ['?caseId=CP-002', '?caseId=CP-001&caseId=CP-002']) {
    await family.request(path + query, undefined, 403);
    await family.request(path + query, { previous: [], reminders: schedule }, 403);
  }
});

test('家屬協助提醒需另獲長輩同意，撤回、重新邀請與到期都不能沿用舊權限', async (t) => {
  let clock = Date.now();
  const api = await fixture(t, () => clock);
  const family = await api.login('family');
  const elder = await api.login('elder');
  const route = '/relationships/reminders';
  const path = '/family/reminders';
  const team = await elder.relationships();
  const link = team.links.find((l) => l.account.id === family.account.id)!;
  const other = team.links.find((l) => l.account.role === 'coach')!;
  const command = { linkId: link.id, enabled: false };
  assert.ok(link.scopes.includes('reminder-manage'));
  await family.request(route, command, 403);
  await elder.request(route, { ...command, enabled: 'on' }, 400);
  await elder.request(route, { ...command, linkId: other.id }, 404);
  await elder.request(route, command);
  const initial = await elder.request<{ reminders: Reminder[] }>('/reminders');
  const denied = async () => {
    await family.request(path, undefined, 403);
    await family.request(path, { previous: initial.reminders, reminders: [] }, 403);
  };
  await denied();
  assert.equal((await family.snapshot()).person.id, 'CP-001');
  await family.request('/relationships/notifications', { enabled: true });
  await denied();
  await elder.request(route, { ...command, enabled: true });
  assert.deepEqual(await family.request(path), { reminders: initial.reminders });
  await elder.request('/relationships/revoke', { linkId: link.id });
  await denied();
  await connect(elder, family, true);
  await denied();
  await elder.request(route, { ...command, enabled: true }, 404);
  const renewed = (await family.relationships()).links.find((item) => item.status === 'active')!;
  await elder.request(route, { linkId: renewed.id, enabled: true });
  await family.request(path);
  clock = Date.parse(renewed.expiresAt);
  await denied();
  await elder.request(route, { linkId: renewed.id, enabled: true }, 404);
});

test('舊邀請或連結的接收人不在照護目錄時，長輩仍可關閉提醒權限與撤回分享', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const family = await api.login('family');
  const linkId = (await family.relationships()).links[0].id;
  const previous = (await family.request<{ reminders: Reminder[] }>('/family/reminders')).reminders;
  await api.db.exec(`insert into access_invitations
    (case_id, id, seq, account_id, days, issued_at, expires_at, status, code_digest)
    values ('CP-001', 'invalid', 1, 'elder', 7, '2026-11-01', '2026-11-08', 'pending', 'invalid');
    insert into access_links (case_id, id, seq, account_id, scopes, granted_at, expires_at, notifications)
    values ('CP-001', 'invalid', 99, 'elder', '{}', '2026-11-01', '2026-11-08', false)`);
  assert.deepEqual((await elder.relationships()).invitations, []);
  await elder.request('/relationships/reminders', { linkId, enabled: false });
  await family.request('/family/reminders', undefined, 403);
  await family.request('/family/reminders', { previous, reminders: [] }, 403);
  await elder.request('/relationships/revoke', { linkId });
  await family.request('/demo', undefined, 403);
});

test('授權期限無法解析時，家屬不能查看、修改或取得提醒權限', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const family = await api.login('family');
  const linkId = (await family.relationships()).links[0].id;
  await api.db.exec("update access_links set expires_at = 'invalid' where account_id = 'family'");
  await family.request('/family/reminders', undefined, 403);
  await family.request('/family/reminders', { previous: [], reminders: [] }, 403);
  await elder.request('/relationships/reminders', { linkId, enabled: true }, 404);
});

test('換綁或變更角色會撤銷提醒管理，改回原帳號也不會自動恢復', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const family = await api.login('family');
  const path = '/family/reminders';
  const previous = (await family.request<{ reminders: Reminder[] }>(path)).reminders;
  const grant = async () => {
    const link = (await elder.relationships()).links.find((item) => item.account.id === 'family')!;
    assert.deepEqual(link.scopes, ['exercise-summary', 'care-status']);
    await elder.request('/relationships/reminders', { linkId: link.id, enabled: true });
    await family.request(path);
  };
  const newUser = '00000000-0000-4000-8000-000000000099';
  const oldLink = (await family.relationships()).links[0];
  await api.db.query("update profiles set auth_user_id = $1 where id = 'family'", [newUser]);
  await family.request(path, undefined, 401);
  await api.json(path, undefined, 403, bearer('test:' + newUser));
  await api.json(path, { previous, reminders: [] }, 403, bearer('test:' + newUser));
  await elder.request('/relationships/reminders', { linkId: oldLink.id, enabled: true }, 404);
  await api.db.query("update profiles set auth_user_id = $1 where id = 'family'", [authUserOf('family')]);
  await family.request(path, undefined, 403);
  await grant();
  await api.db.exec("update profiles set role = 'care' where id = 'family'; update profiles set role = 'family' where id = 'family'");
  await family.request(path, undefined, 403);
  await grant();
  await api.db.query("update profiles set auth_user_id = $1 where id = 'elder'", [newUser]);
  await family.request(path, undefined, 403);
  await api.db.query("update profiles set auth_user_id = $1 where id = 'elder'", [authUserOf('elder')]);
  await family.request(path, undefined, 403);
  await grant();
  assert.deepEqual((await elder.request<{ reminders: Reminder[] }>('/reminders')).reminders, previous);
});

test('任一方的 Auth 帳號以相同 UUID 重建時，舊提醒授權不能沿用', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const family = await api.login('family');
  const path = '/family/reminders';
  const previous = (await family.request<{ reminders: Reminder[] }>(path)).reminders;
  for (const role of ['family', 'elder'] as const) {
    const oldLink = (await family.relationships()).links[0];
    await api.db.exec("update access_links set reminder_bound_at = clock_timestamp() - interval '1 second' where account_id = 'family'");
    await api.db.query('delete from auth.users where id = $1', [authUserOf(role)]);
    await api.db.query('insert into auth.users (id, created_at) values ($1, clock_timestamp())', [authUserOf(role)]);
    await family.request(path, undefined, 403);
    await family.request(path, { previous, reminders: [] }, 403);
    const link = (await elder.relationships()).links.find((item) => item.account.id === 'family')!;
    assert(!link.scopes.includes('reminder-manage'));
    assert.notEqual(link.id, oldLink.id);
    await elder.request('/relationships/reminders', { linkId: oldLink.id, enabled: true }, 404);
    await elder.request('/relationships/reminders', { linkId: link.id, enabled: true });
    assert.deepEqual((await family.request<{ reminders: Reminder[] }>(path)).reminders, previous);
  }
});

test('查詢提醒期間若連結被換掉，不能把新帳號的建立時間和舊授權拼在一起', async (t) => {
  const real = await openTestDb(t);
  let replace = false;
  const db: Db = {
    ...real,
    transaction: (run) => real.transaction((tx) => run({
      ...tx,
      async query<T>(sql: string, params?: readonly unknown[]) {
        const result = await tx.query<T>(sql, params);
        // 模擬 READ COMMITTED 下，下一句看到另一個請求剛清掉同意、換過編號的連結。
        if (replace && sql.startsWith('select * from access_links')) {
          replace = false;
          await tx.exec(`update access_links set id = 'replaced', reminder_bound_at = clock_timestamp(),
            scopes = array_remove(scopes, 'reminder-manage') where account_id = 'family'`);
        }
        return result;
      },
    })),
  };
  const api = await fixture(t, undefined, db);
  const family = await api.login('family');
  const path = '/family/reminders';
  const previous = (await family.request<{ reminders: Reminder[] }>(path)).reminders;
  replace = true;
  await family.request(path, { previous, reminders: [] }, 403);
  assert.equal(replace, false);
  const elder = await api.login('elder');
  assert.deepEqual((await elder.request<{ reminders: Reminder[] }>('/reminders')).reminders, previous);
});

test('重建帳號時清除舊同意與家屬操作共用同一把個案鎖', onlyPostgres, async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  await api.db.exec("update access_links set reminder_bound_at = now() - interval '2 days' where account_id = 'family'");
  let refresh!: Promise<RelationshipView>;
  await api.db.transaction(async (tx) => {
    await lockCase(tx, 'CP-001');
    refresh = elder.relationships();
    const early = await Promise.race([
      refresh.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 300)),
    ]);
    assert.equal(early, false, '個案鎖尚未放開時不得更新授權');
  });
  const link = (await refresh).links.find((item) => item.account.id === 'family')!;
  assert(!link.scopes.includes('reminder-manage'));
});

test('Auth 暫時無法查核時仍可撤權，但家屬不能讀寫提醒，長輩不能誤開新權限', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const family = await api.login('family');
  await api.db.exec('alter table auth.users rename to unavailable_users');
  const linkId = (await family.relationships()).links[0].id;
  await family.request('/family/reminders', undefined, 503);
  await family.request('/family/reminders', { previous: [], reminders: [] }, 503);
  await elder.request('/relationships/reminders', { linkId, enabled: false });
  await elder.request('/relationships/reminders', { linkId, enabled: true }, 503);
  await family.request('/family/reminders', undefined, 403);
  await elder.request('/reminders');
});

test('家屬協助提醒在交易開始前被取消，舊畫面不能再改動長輩的時程', async (t) => {
  const hook = beforeNextTransaction(await openTestDb(t));
  const api = await fixture(t, undefined, hook.db);
  const elder = await api.login('elder');
  const family = await api.login('family');
  const link = (await family.relationships()).links[0];
  const initial = await elder.request<{ reminders: Reminder[] }>('/reminders');
  hook.arm(() => elder.request('/relationships/reminders', { linkId: link.id, enabled: false }));
  await family.request('/family/reminders', { previous: initial.reminders, reminders: [] }, 403);
  assert.deepEqual(await elder.request('/reminders'), initial);
});

test('長輩本人可以更改提醒，拒絕重複和無效時間，家屬不能使用本人端點', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const family = await api.login('family');
  await family.request('/reminders', undefined, 403);
  await family.request('/reminders', { reminders: [] }, 403);
  await family.request('/reminders/subscribe', {}, 403);
  const initial = await elder.request<{ reminders: { kind: string }[]; publicKey: string | null }>('/reminders');
  assert.equal(initial.publicKey, null);
  assert.equal(initial.reminders.some((item) => item.kind === 'medication'), false);
  const water = { kind: 'water', time: '10:15' };
  const saved = { reminders: [water, { kind: 'medication', time: '17:30' }] };
  await elder.request('/reminders', { ...saved, previous: initial.reminders });
  // 第二台裝置用原來的清單改喝水時間，不能把剛新增的吃藥提醒蓋掉。
  await elder.request('/reminders', { reminders: [water], previous: initial.reminders }, 409);
  const chat = await elder.request<ChatResult>('/chat', { message: '我的提醒' });
  assert.match(chat.reply, /10:15 喝水.*17:30 吃藥/);
  const requestDraft = { message: '每天早上九點提醒我喝水' };
  const draft = await elder.request<ChatResult>('/chat', requestDraft);
  assert.deepEqual(draft.reminderDraft, { kind: 'water', time: '09:00' });
  assert.doesNotMatch(draft.reply, /10:15|17:30|已新增/);
  assert.deepEqual(await elder.request('/reminders'), { ...saved, publicKey: null });
  assert.equal((await family.request<ChatResult>('/chat', requestDraft)).reminderDraft, undefined);
  assert.doesNotMatch((await family.request<ChatResult>('/chat', { message: '我的提醒' })).reply, /17:30/);
  for (const reminders of [[water, water], [{ ...water, time: '24:00' }], [{ ...water, kind: 'other' }], ['10:15']]) {
    await elder.request('/reminders', { reminders, previous: saved.reminders }, 400);
  }
  const next = await fixture(t, undefined, api.db);
  assert.deepEqual(await (await next.login('elder')).request('/reminders'), { ...saved, publicKey: null });
  await elder.request('/reminders', { reminders: [] }, 400);
  await elder.request('/reminders', { reminders: [], previous: saved.reminders });
  assert.match((await elder.request<ChatResult>('/chat', { message: '我的提醒' })).reply, /尚未設定/);
  assert.deepEqual(await elder.request('/reminders'), { reminders: [], publicKey: null });
});

test('長輩可以更正未確認提醒；查詢仍讀取已儲存的清單', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const family = await api.login('family');
  const original = await elder.request('/reminders');
  const pendingReminder = { kind: 'medication', time: null };
  const correction = { message: '改成晚上九點', pendingReminder };
  const revised = await elder.request<ChatResult>('/chat', correction);
  assert.deepEqual(revised.reminderDraft, { kind: 'medication', time: '21:00' });
  const query = await elder.request<ChatResult>('/chat', {
    message: '我的吃藥提醒在晚上八點嗎？', pendingReminder: revised.reminderDraft,
  });
  assert.equal(query.reminderDraft, undefined);
  assert.match(query.reply, /10:00 喝水/);
  assert.equal((await family.request<ChatResult>('/chat', correction)).reminderDraft, undefined);
  for (const invalid of [{ kind: 'other', time: null }, { kind: 'water', time: '26:00' }]) {
    await elder.request('/chat', { ...correction, pendingReminder: invalid }, 400);
  }
  assert.deepEqual(await elder.request('/reminders'), original);
});

test('裝置推播只會送到本人已登記的瀏覽器，拒絕內網網址與無效金鑰', async (t) => {
  const sent: string[] = [];
  const api = await fixture(t, undefined, undefined, {
    publicKey: 'public-test-key',
    send: async ({ endpoint }, kind) => { sent.push(kind + ' ' + endpoint); },
  });
  const elder = await api.login('elder');
  const family = await api.login('family');
  const key = async () => (await elder.request<{ publicKey: string | null }>('/reminders')).publicKey;
  assert.equal(await key(), null, '無法查核 Auth 時仍可使用站內提醒');
  await seedPushUsers(api.db);
  assert.equal(await key(), 'public-test-key', 'Auth 恢復後重新載入即可啟用推播');
  const endpoint = 'https://fcm.googleapis.com/fcm/send/example';
  const keys = { p256dh: createECDH('prime256v1').generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') };
  for (const url of ['http://127.0.0.1/test', 'https://fcm.googleapis.com.attacker.test/push', 'https://example.com@web.push.apple.com/abc']) {
    await elder.request('/reminders/subscribe', { subscription: { endpoint: url, keys } }, 400);
  }
  await elder.request('/reminders/subscribe', { subscription: { endpoint, keys: { ...keys, auth: 'bad' } } }, 400);
  await elder.request('/reminders/test', { endpoint }, 404);
  await elder.request('/reminders/subscribe', { subscription: { endpoint, keys } });
  const status = (auth: string) => elder.request('/reminders/status', { subscription: { endpoint, keys: { ...keys, auth } } });
  assert.deepEqual(await status(keys.auth), { subscribed: true });
  assert.deepEqual(await status(randomBytes(16).toString('base64url')), { subscribed: false });
  await family.request('/reminders/test', { endpoint }, 403);
  await family.request('/reminders/unsubscribe', { endpoint }, 403);
  await elder.request('/reminders/test', { endpoint });
  await elder.request('/reminders/test', { endpoint }, 429);
  await elder.request('/reminders/unsubscribe', { endpoint });
  assert.deepEqual(await status(keys.auth), { subscribed: false });
  await elder.request('/reminders/test', { endpoint }, 404);
  assert.deepEqual(sent, ['test ' + endpoint]);
});

test('展示模式開關可查詢；切換、登入、登出端點都已移除，Cookie 不能當登入憑證', async (t) => {
  const api = await fixture(t);
  assert.deepEqual(await api.json('/auth/demo-switch'), { enabled: true });
  const elder = await api.login('elder');
  await elder.request<ApiError>('/auth/demo-switch', { role: 'family' }, 404);
  await elder.request<ApiError>('/auth/login', { username: 'elder', password: 'x' }, 404);
  await elder.request<ApiError>('/auth/logout', {}, 404);
  // 被移除的端點不會發 Cookie；只帶 Cookie 也不能讀個案
  const response = await api.raw('/auth/demo-switch', { role: 'family' }, bearer('test:' + authUserOf('elder')));
  assert.equal(response.headers.get('Set-Cookie'), null);
  await api.json<ApiError>('/demo', undefined, 401, { Cookie: 'careproof_session=' + 'b'.repeat(64) });
});

test('關閉展示模式時，查詢開關回 enabled: false', async (t) => {
  const db = await openTestDb(t);
  await seedCase(db, Date.now);
  const { authenticator } = fakeAuthenticator();
  const app = await createApp({ db, authenticator, demoSwitch: false });
  const response = await app.handle(new Request('http://127.0.0.1/api/auth/demo-switch'));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { enabled: false });
});

// 剛好 size 位元組的 JSON 物件（enabled 為 true，其餘用 pad 補滿）
function jsonOfSize(size: number) {
  const base = '{"enabled":true,"pad":""}';
  return base.slice(0, -2) + 'a'.repeat(size - base.length) + base.slice(-2);
}

const jsonHeaders = { 'Content-Type': 'application/json' };

test('內文上限 8192 位元組：剛好可以、多一個位元組被拒、Content-Length 說小也擋得住', async (t) => {
  const api = await fixture(t);
  const family = { ...bearer('test:' + authUserOf('family')), ...jsonHeaders };
  const post = (body: string, extra: Record<string, string> = {}) =>
    api.send('/relationships/notifications', { method: 'POST', headers: { ...family, ...extra }, body });
  assert.equal(new TextEncoder().encode(jsonOfSize(8192)).length, 8192);
  assert.equal((await post(jsonOfSize(8192))).status, 200);
  const tooLarge = await post(jsonOfSize(8193));
  assert.equal(tooLarge.status, 413);
  assert.deepEqual(await tooLarge.json(), { error: '請縮短輸入內容。' } satisfies ApiError);
  // 全形字：字元數沒超過、位元組數超過
  assert.equal((await post(JSON.stringify({ enabled: true, pad: '長'.repeat(2731) }))).status, 413);
  assert.equal((await post(jsonOfSize(9000), { 'Content-Length': '10' })).status, 413);
});

test('內文超過上限就中止讀取', async (t) => {
  const api = await fixture(t);
  const chunk = new Uint8Array(1024).fill(97);
  let pulls = 0;
  // 保險：萬一讀取沒有中止，串流在 200 塊後自己結束，測試是失敗而不是卡死
  const endless = new ReadableStream<Uint8Array>({
    async pull(controller) {
      pulls += 1;
      await new Promise((resolve) => setImmediate(resolve));
      if (pulls >= 200) controller.close();
      else controller.enqueue(chunk);
    },
  });
  // 只計算處理串流的時間，避免 PGlite 建庫與載入示範資料占用時限。
  await t.test('永遠不結束的串流回 413，而且只讀了有限幾塊', { timeout: 2000 }, async () => {
    const response = await api.send('/relationships/notifications', {
      method: 'POST',
      headers: { ...bearer('test:' + authUserOf('family')), ...jsonHeaders },
      body: endless,
      duplex: 'half',
    });
    assert.equal(response.status, 413);
    assert.deepEqual(await response.json(), { error: '請縮短輸入內容。' } satisfies ApiError);
    assert(pulls <= 12, '讀了 ' + pulls + ' 塊');
  });
});

test('once：並行呼叫兩次只執行一次，成功後不再執行', async () => {
  const slot: Slot<number> = {};
  let runs = 0;
  const start = async () => {
    runs += 1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return runs;
  };
  const [first, second] = await Promise.all([once(slot, start), once(slot, start)]);
  assert.equal(first, 1);
  assert.equal(second, 1);
  assert.equal(await once(slot, start), 1);
  assert.equal(runs, 1);
});

test('once：失敗會清掉快取，下一次呼叫重試；重試成功後不再執行', async () => {
  const slot: Slot<string> = {};
  let runs = 0;
  const start = async () => {
    runs += 1;
    if (runs === 1) throw new Error('第一次失敗');
    return 'ok';
  };
  await assert.rejects(once(slot, start), /第一次失敗/);
  assert.equal(await once(slot, start), 'ok');
  assert.equal(await once(slot, start), 'ok');
  assert.equal(runs, 2);
});

test('內文解析：壞掉的 JSON 與非物件回 400；不是 JSON 的 Content-Type 當作沒有內文', async (t) => {
  const api = await fixture(t);
  const family = bearer('test:' + authUserOf('family'));
  const post = (body: string, type: string) =>
    api.send('/relationships/notifications', { method: 'POST', headers: { ...family, 'Content-Type': type }, body });
  for (const body of ['{"enabled":', '5', '"x"', 'null']) {
    const response = await post(body, 'application/json');
    assert.equal(response.status, 400, body);
    assert.deepEqual(await response.json(), { error: 'JSON 格式錯誤。' } satisfies ApiError, body);
  }
  const array = await post('[]', 'application/json; charset=utf-8');
  assert.equal(array.status, 400);
  assert.deepEqual(await array.json(), { error: '請傳送 JSON 物件。' } satisfies ApiError);
  const plain = await post('{"enabled":true}', 'text/plain');
  assert.equal(plain.status, 400);
  assert.deepEqual(await plain.json(), { error: '請傳送 JSON 物件。' } satisfies ApiError);
  assert.equal((await post('{"enabled":true}', 'Application/JSON')).status, 200);
});

test('POST 帶別的網站的 Origin 被拒；同主機或沒有 Origin 照常；GET 不檢查', async (t) => {
  const api = await fixture(t);
  const family = { ...bearer('test:' + authUserOf('family')), ...jsonHeaders };
  const post = (origin?: string) => api.send('/relationships/notifications', {
    method: 'POST',
    headers: origin === undefined ? family : { ...family, Origin: origin },
    body: '{"enabled":true}',
  });
  for (const origin of ['http://evil.example', 'not a url', 'null', 'http://127.0.0.1:81']) {
    const response = await post(origin);
    assert.equal(response.status, 403, origin);
    assert.deepEqual(await response.json(), { error: '請從工作台送出這項操作。' } satisfies ApiError, origin);
  }
  assert.equal((await post('http://127.0.0.1')).status, 200);
  assert.equal((await post()).status, 200);
  assert.equal((await api.raw('/auth/demo-switch', undefined, { Origin: 'http://evil.example' })).status, 200);
});

test('不在路由表的路徑一律 404，而且所有回應都帶 no-store', async (t) => {
  const api = await fixture(t);
  const elder = bearer('test:' + authUserOf('elder'));
  const missing: [string, string][] = [
    // '/demo/'：實機上 Next 會先把結尾斜線 308 轉到 `/api/demo`，到不了這裡；這裡鎖的是處理器自己不做寬鬆比對
    ['GET', '/actions'], ['POST', '/health'], ['GET', '/demo/extra'], ['GET', '/demo/'], ['GET', '/'], ['POST', '/demo'],
  ];
  for (const [method, path] of missing) {
    const response = await api.send(path, { method, headers: { ...elder, ...jsonHeaders }, body: method === 'POST' ? '{}' : undefined });
    assert.equal(response.status, 404, method + ' ' + path);
    assert.deepEqual(await response.json(), { error: '找不到這個 API。' } satisfies ApiError, path);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }
  const outside = await api.app.handle(new Request('http://127.0.0.1/index.html', { headers: { Host: '127.0.0.1' } }));
  assert.equal(outside.status, 404);
  assert.equal(outside.headers.get('Cache-Control'), 'no-store');
  const ok = await api.raw('/health');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Cache-Control'), 'no-store');
  assert.equal((await api.raw('/demo')).headers.get('Cache-Control'), 'no-store');
});

test('路由丟出不認得的錯：回 500，內文不含原始訊息，訊息只進 log', async (t) => {
  const api = await fixture(t);
  const logged = t.mock.method(console, 'error', () => {});
  // 讀內文的串流中途壞掉：不是 DemoError 也不是 SyntaxError
  const broken = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.error(new Error('secret-internal-detail'));
    },
  });
  const response = await api.send('/relationships/notifications', {
    method: 'POST',
    headers: { ...bearer('test:' + authUserOf('family')), ...jsonHeaders },
    body: broken,
    duplex: 'half',
  });
  assert.equal(response.status, 500);
  const text = await response.text();
  assert.deepEqual(JSON.parse(text), { error: '服務暫時無法完成操作，請再試一次。' } satisfies ApiError);
  assert(!text.includes('secret-internal-detail'), text);
  assert.equal(logged.mock.callCount(), 1);
});

test('驗證服務連不上時，讀個案與查登入狀態都回 503，不是 200 也不是 401', async (t) => {
  const api = await fixture(t);
  const headers = bearer('test:' + authUserOf('elder'));
  api.auth.failing = true;
  for (const path of ['/demo', '/auth/session', '/relationships']) {
    const response = await api.raw(path, undefined, headers);
    assert.equal(response.status, 503, path);
    assert.equal((await response.json() as ApiError).error, '登入驗證服務暫時無法使用，請稍後再試。', path);
  }
  const write = await api.raw('/actions', { role: 'elder', action: 'help' }, headers);
  assert.equal(write.status, 503);
  // 沒有 token 的請求不需要驗證服務，照常是 401
  await api.json<ApiError>('/demo', undefined, 401);
  api.auth.failing = false;
  await api.json<AuthorizedSnapshot>('/demo', undefined, 200, headers);
});

test('驗證服務連不上時只記錯誤種類：記一行，不含 token 與完整訊息', async (t) => {
  const api = await fixture(t);
  const token = 'test:' + authUserOf('elder');
  const logged = t.mock.method(console, 'error', () => {});
  api.auth.failing = true;
  await api.raw('/demo', undefined, bearer(token));
  assert.equal(logged.mock.callCount(), 1);
  const text = logged.mock.calls[0].arguments.map(String).join(' ');
  assert(text.includes('Error'));
  assert(!text.includes(token) && !text.includes(authUserOf('elder')), text);
  assert(!text.includes('JWKS 連不上'), text);
});

test('只有 role 是 elder、但不是這個個案 owner 的帳號：管不了授權，也讀不到個案', async (t) => {
  const api = await fixture(t);
  await api.db.query(
    `insert into profiles (id, auth_user_id, username, name, role, organization, scopes)
     values ('elder2', '00000000-0000-4000-8000-000000000006', 'elder2', '另一位', 'elder', null, '{}')`,
  );
  const elder = await api.login('elder');
  const careLink = (await elder.relationships()).links.find((item) => item.account.id === 'care');
  assert(careLink);
  const other = bearer('test:00000000-0000-4000-8000-000000000006');
  await api.json<ApiError>('/relationships/revoke', { linkId: careLink.id }, 403, other);
  await api.json<ApiError>('/relationships/invite', { accountId: 'medical', days: 7 }, 403, other);
  await api.json<ApiError>('/demo', undefined, 403, other);
  await api.json<ApiError>('/actions', { action: 'reset' }, 403, other);
  const after = (await elder.relationships()).links.find((item) => item.id === careLink.id);
  assert.equal(after?.status, 'active');
  // 看自己的授權關係：不是 owner，所以什麼都看不到
  const view = await api.json<RelationshipView>('/relationships', undefined, 200, other);
  assert.deepEqual(view.links, []);
  assert.deepEqual(view.directory, []);
  assert.deepEqual(view.invitations, []);
});

test('點名邀請綁定帳號，接收後可明確撤回', async (t) => {
  const api = await rosterFixture(t);
  const elder = await api.login('elder');
  const medical = await api.login('medical');
  const family = await api.login('family');
  await revokeActive(elder, 'medical');
  const others = ['CP-004', 'CP-007', 'CP-002', 'CP-005', 'CP-009', 'CP-003', 'CP-006', 'CP-008', 'CP-010'];
  await medical.request<ApiError>('/demo', undefined, 403);
  await medical.request<ApiError>('/verify', { role: 'medical', versionId: 'v1', mode: 'original' }, 403);
  await family.request<ApiError>('/relationships/invite', { accountId: 'medical', days: 30 }, 403);
  await elder.request<ApiError>('/relationships/invite', { accountId: 'other-provider', days: 30 }, 404);

  const invitation = await invite(elder, medical.account.id);
  assert.deepEqual(await caseIds(medical), others);
  assert.equal(invitation.account.id, medical.account.id);
  assert.equal(invitation.days, 7);
  assert.equal(invitation.caseId, 'CP-001');
  await family.request<ApiError>('/relationships/accept', { code: invitation.code }, 403);

  const accepted = await medical.request<RelationshipView>('/relationships/accept', { code: invitation.code });
  assert.deepEqual(await caseIds(medical), ['CP-001', ...others]);
  assert.equal(accepted.directory.length, 0);
  const link = accepted.links.find((item) => item.account.id === medical.account.id);
  assert.equal(link?.status, 'active');
  assert.equal(Date.parse(link.expiresAt) - Date.parse(link.grantedAt), 7 * day);
  assert.equal((await medical.snapshot()).versions.length, 1);
  await medical.request<ApiError>('/relationships/accept', { code: invitation.code }, 409);

  const revoke = await elder.request<RelationshipView>('/relationships/revoke', { linkId: link.id });
  assert.deepEqual(await caseIds(medical), others);
  assert.equal(revoke.links.find((item) => item.id === link.id)?.status, 'revoked');
  const denied = await medical.request<ApiError>('/demo?caseId=CP-001', undefined, 403);
  assert.match(denied.error, /分享已撤回/);
  assert.deepEqual(await medical.request<ApiError>('/relationships?caseId=CP-001', undefined, 403), denied);
  await medical.request<ApiError>('/demo', undefined, 403);
});

test('邀請與授權各自到期，有效登入無法讀取逾期個案', async (t) => {
  let time = Date.parse('2026-12-06T14:00:00+08:00');
  const api = await rosterFixture(t, () => time);
  const elder = await api.login('elder');
  const medical = await api.login('medical');
  await revokeActive(elder, 'medical');
  const first = await invite(elder, medical.account.id);
  time = Date.parse(first.expiresAt) + 1;
  await medical.request<ApiError>('/relationships/accept', { code: first.code }, 409);

  const accepted = await connect(elder, medical);
  const active = accepted.links.find((item) => item.status === 'active');
  assert(active);
  time = Date.parse(active.expiresAt) + 1;
  // 原本斷言 /auth/session 在 8 小時後回 account: null；session 已刪、登入期限交給 Supabase 的 token（server/auth.test.ts 驗過期），
  // 所以改斷言 token 仍有效時，授權逾期讀不到個案（/demo 回 403）
  await medical.request<ApiError>('/demo', undefined, 403);
  const renewed = await api.login('medical');
  const expired = await renewed.request<ApiError>('/demo?caseId=CP-001', undefined, 403);
  assert.match(expired.error, /分享已過期/);
  assert.deepEqual(await renewed.request<ApiError>('/relationships?caseId=CP-001', undefined, 403), expired);
  await renewed.request<ApiError>('/demo', undefined, 403);
  assert.deepEqual(await caseIds(renewed), ['CP-004', 'CP-007', 'CP-002', 'CP-005', 'CP-009', 'CP-003', 'CP-006', 'CP-008', 'CP-010']);
  time += 30 * day;
  assert.deepEqual(await caseIds(renewed), []);
});

test('專業帳號只收到可開啟的長輩卡片，未授權者不得查閱名單或個案', async (t) => {
  const api = await rosterFixture(t);
  await api.json<ApiError>('/cases', undefined, 401);
  for (const role of ['elder', 'family'] as const) {
    const client = await api.login(role);
    await client.request<ApiError>('/cases', undefined, 403);
    await client.request<ApiError>('/demo?caseId=CP-002', undefined, 403);
  }

  // 名單依「緊急 > 需留意 > 未見警示」排序。
  const roster = ['CP-001', 'CP-004', 'CP-007', 'CP-002', 'CP-005', 'CP-009', 'CP-003', 'CP-006', 'CP-008', 'CP-010'];
  const levels = {
    'CP-001': 'urgent', 'CP-002': 'watch', 'CP-003': 'safe', 'CP-004': 'urgent', 'CP-005': 'watch',
    'CP-006': 'safe', 'CP-007': 'urgent', 'CP-008': 'safe', 'CP-009': 'watch', 'CP-010': 'safe',
  } as const;
  for (const role of ['care', 'coach', 'medical'] as const) {
    const client = await api.login(role);
    const { cases } = await client.request<{ cases: CaseSummary[] }>('/cases');
    assert.deepEqual(cases.map(({ id }) => id), roster);
    for (const { risk, riskReasons, ...card } of cases) {
      const { person } = await client.request<AuthorizedSnapshot>('/demo?caseId=' + card.id);
      assert.deepEqual(card, { id: person.id, name: person.name, age: person.age });
      assert.equal(risk, levels[card.id as keyof typeof levels]);
      assert(riskReasons.length > 0);
    }
    await client.request<ApiError>('/demo?caseId=CP-011', undefined, 403);
    await client.request<ApiError>('/relationships?caseId=CP-011', undefined, 403);
  }
});

test('新增的專業帳號只看得到各自授權的三位長輩', async (t) => {
  const api = await rosterFixture(t);
  const secondaryCases = {
    'care-b': ['CP-009', 'CP-003', 'CP-006'],
    'coach-b': ['CP-002', 'CP-005', 'CP-008'],
    'medical-b': ['CP-004', 'CP-007', 'CP-010'],
  };
  for (const [id, expected] of Object.entries(secondaryCases)) {
    const profile = demoProfiles.find((item) => item.id === id);
    assert(profile);
    const headers = bearer('test:' + profile.authUserId);
    const { cases } = await api.json<{ cases: CaseSummary[] }>('/cases', undefined, 200, headers);
    assert.deepEqual(cases.map((item) => item.id), expected);
    await api.json<ApiError>('/demo?caseId=CP-001', undefined, 403, headers);
  }
});

test('個案清單僅向具詳細資料授權的角色顯示逐分鐘血氧衍生的警示', async (t) => {
  const api = await rosterFixture(t);
  const coach = await api.login('coach');
  const care = await api.login('care');
  const { sessions } = await coach.request<AuthorizedSnapshot>('/demo?caseId=CP-002');
  const latest = sessions[0];
  assert(latest?.samples[0]);
  const samples = [{ ...latest.samples[0], spo2: 88 }, ...latest.samples.slice(1)];
  await api.db.query('update exercise_sessions set body = $1 where case_id = $2 and id = $3',
    [JSON.stringify({ ...latest, samples }), 'CP-002', latest.id]);
  const reasons = async (viewer: Client) => (await caseCards(viewer)).find(({ id }) => id === 'CP-002')?.riskReasons.join(' ');
  assert.match(await reasons(coach) ?? '', /血氧/);
  assert.doesNotMatch(await reasons(care) ?? '', /血氧/);
});

test('既有案例保留原場次和版本，畫面不套用新案例的心率中止警示', () => {
  const state = initialState();
  const current = snapshot(state);
  const primary = state.sessions.find(({ id }) => id === current.versionSessionId);
  assert(primary);
  const legacy = { ...primary, durationMinutes: 20, stoppedEarly: false, stopReason: null, selfReport: null,
    gap: { fromMinute: 8, toMinute: 12 }, missingMinutes: 4 };
  state.sessions = state.sessions.map((item) => item.id === legacy.id ? legacy : item);
  const retained = snapshot(state);
  assert.equal(current.familyReportThrough, '2026-11-19');
  assert.equal(retained.familyReportThrough, '2026-11-18');
  assert.deepEqual(retained.sessions.find(({ id }) => id === legacy.id), legacy);
  assert.deepEqual(retained.versions, current.versions);
  assert.equal(retained.alerts.some(({ sessionId, level }) => sessionId === legacy.id && level === 'stop'), false);
});

test('既有個案的其他場次不套用新版種子的警示或缺測檢查', () => {
  const monitor = seedForCase('CP-004');
  const monitored = initialState(monitor);
  monitored.sessions = monitored.sessions.map((item) => item.id === monitor.followUp.id
    ? { ...item, durationMinutes: 18, stoppedEarly: false, stopReason: null, peakBpm: 105 }
    : item);
  assert(snapshot(initialState(monitor), monitor).alerts.some(({ sessionId }) => sessionId === monitor.followUp.id));
  assert(!snapshot(monitored, monitor).alerts.some(({ sessionId }) => sessionId === monitor.followUp.id));

  const gapped = seedForCase('CP-002');
  const complete = initialState(gapped);
  complete.sessions = complete.sessions.map((item) => item.id === gapped.scenario.id
    ? { ...item, gap: null, missingMinutes: 0 }
    : item);
  assert(snapshot(initialState(gapped), gapped).intake.some(({ check }) => check === 'gap'));
  assert(!snapshot(complete, gapped).intake.some(({ check }) => check === 'gap'));
});

test('求助名單只置頂待接手的卡片，同類依編號排序，接手後恢復原狀', async (t) => {
  const api = await rosterFixture(t);
  const care = await api.login('care');
  const original = await caseCards(care);
  const byId = (id: string) => {
    const card = original.find((item) => item.id === id);
    assert(card);
    return card;
  };
  // 示範登入的長輩本人只對應 CP-001，其他個案透過各自的工作流程發出求助。
  for (const caseId of ['CP-003', 'CP-002']) {
    const demo = await createDemo({ db: api.db, now: Date.now, caseId });
    await demo.apply({ role: 'elder', action: 'help' });
  }
  // 求助會把個案提升為緊急並排到最前，原因第一條為求助
  const helped = (card: CaseSummary): CaseSummary => ({ ...card, pendingHelp: true, risk: 'urgent' });
  const brief = (cards: CaseSummary[]) => cards.map((card) => ({ ...card, riskReasons: [] }));
  const now = await caseCards(care);
  assert.deepEqual(brief(now.slice(0, 3)), brief([helped(byId('CP-002')), helped(byId('CP-003')), byId('CP-001')]));
  assert.match(now[0].riskReasons[0], /求助/);
  const accept = { role: 'care', action: 'accept-help' };
  await care.request('/actions?caseId=CP-002', accept);
  const mid = await caseCards(care);
  assert.equal(mid[0].id, 'CP-003');
  assert.equal(mid[0].pendingHelp, true);
  assert.equal(Boolean(mid.find((card) => card.id === 'CP-002')?.pendingHelp), false);
  await care.request('/actions?caseId=CP-003', accept);
  assert.deepEqual(await caseCards(care), original);
});

test('求助名單不向教練、醫療或缺少照護工作授權的居服員透露欄位或排序', async (t) => {
  const api = await rosterFixture(t);
  const care = await api.login('care');
  const coach = await api.login('coach');
  const medical = await api.login('medical');
  const original = await caseCards(care);
  const coachCards = await caseCards(coach);
  const medicalCards = await caseCards(medical);
  // 即使其他角色的連結誤含照護工作範圍，仍須檢查角色。
  await api.db.query(`update access_links set scopes = array_append(scopes, 'care-workflow')
    where account_id in ('coach', 'medical')`);
  for (const caseId of ['CP-002', 'CP-003']) {
    const demo = await createDemo({ db: api.db, now: Date.now, caseId });
    await demo.apply({ role: 'elder', action: 'help' });
  }
  assert.deepEqual(await caseCards(coach), coachCards);
  assert.deepEqual(await caseCards(medical), medicalCards);
  assert.deepEqual((await caseIds(care)).slice(0, 3), ['CP-002', 'CP-003', 'CP-001']);
  await api.db.query(`update access_links set scopes = array_remove(scopes, 'care-workflow')
    where account_id = 'care'`);
  assert.deepEqual(await caseCards(care), original);
  await care.request('/actions?caseId=CP-002', { role: 'care', action: 'accept-help' }, 403);
});

test('求助名單在授權撤回或到期時移除仍待接手的個案', async (t) => {
  let time = Date.parse('2026-12-06T14:00:00+08:00');
  const api = await rosterFixture(t, () => time);
  const care = await api.login('care');
  const elder = await api.login('elder');
  const link = (await elder.relationships()).links.find((item) => item.account.id === 'care');
  assert(link);
  await elder.action({ role: 'elder', action: 'help' });
  assert.equal((await caseCards(care))[0].pendingHelp, true);
  await elder.request('/relationships/revoke', { linkId: link.id });
  assert.equal((await caseIds(care)).includes('CP-001'), false);
  await connect(elder, care);
  assert.equal((await caseCards(care))[0].id, 'CP-001');
  assert.equal((await caseCards(care))[0].pendingHelp, true);
  time += 7 * day;
  assert.equal((await caseIds(care)).includes('CP-001'), false);
});

test('個案的照護關係、醫療查驗與具名查閱紀錄各自獨立', async (t) => {
  const api = await rosterFixture(t);
  const medical = await api.login('medical');
  const elder = await api.login('elder');
  const team = await medical.request<RelationshipView>('/relationships?caseId=CP-003');
  assert.deepEqual(team.links.map(({ caseId, account }) => [caseId, account.id]), [['CP-003', 'medical']]);
  await elder.request<ApiError>('/relationships/revoke', { linkId: team.links[0].id }, 404);
  const family = await api.login('family');
  await family.request<ApiError>('/relationships/notifications?caseId=CP-003', { enabled: true }, 403);
  assert.equal((await family.relationships()).links[0].notifications, false);
  const review = { versionId: 'v1', note: '已查閱林阿姨的運動紀錄。' };
  const verified = await medical.request<VerifyResult>('/verify?caseId=CP-003', { versionId: 'v1', mode: 'original' });
  assert.ok(verified.sourceValid && verified.versionValid);
  await medical.request<AuthorizedSnapshot>('/reviews?caseId=CP-003', review);
  const saved = await medical.request<AuthorizedSnapshot>('/demo?caseId=CP-003');
  const other = await medical.request<AuthorizedSnapshot>('/demo?caseId=CP-004');
  assert.equal(saved.reviews?.[0]?.note, review.note);
  assert.deepEqual(other.reviews, []);
  assert.deepEqual((await medical.request<AuthorizedSnapshot>('/demo?caseId=CP-001')).reviews, []);
  assert.notEqual(saved.versions[0].sourceDigest, other.versions[0].sourceDigest);
});

test('保留運動時間與心率缺口，教練可查逐分鐘資料', async (t) => {
  const api = await fixture(t);
  const coach = await api.login('coach');
  const snapshot = await coach.snapshot();
  assert.equal(snapshot.sessions.length, 24);
  assert.equal(snapshot.task, null);
  assert.equal(snapshot.help, null);
  assert.deepEqual(snapshot.timeline, []);
  assert.deepEqual(snapshot.versions, []);
  const target = snapshot.sessions.find((session) => session.id === snapshot.scenarioSessionId);
  assert(target);
  // 主範例：心跳很快、很喘，第 11 分鐘停止，不是缺測
  assert.equal(target.durationMinutes, 11);
  assert.equal(target.targetMinutes, 20);
  assert.equal(target.stoppedEarly, true);
  assert.equal(target.stopReason, 'heart-rate');
  assert.equal(target.selfReport, '心跳好快、很喘，沒辦法繼續運動。');
  assert.equal(target.missingMinutes, 0);
  assert.equal(target.gap, null);
  assert(snapshot.plan && (target.peakBpm ?? 0) > snapshot.plan.bpmCeiling);
  const gaps = snapshot.sessions.filter(({ missingMinutes }) => missingMinutes > 0);
  assert.deepEqual(gaps.map(({ id, durationMinutes, missingMinutes }) => [id, durationMinutes, missingMinutes]), [
    ['TSX-004', 18, 2],
    ['TSX-H006', 14, 3],
  ]);
  assert.deepEqual(gaps[0].samples.filter(({ bpm }) => bpm === null).map(({ minute }) => minute), [8, 9]);
  assert.deepEqual(new Set(snapshot.sessions.map(({ equipment }) => equipment)), new Set(['cycle', 'arm', 'strength']));
  assert(snapshot.sessions.some(({ strength }) => strength.length > 0));
  assert.equal(snapshot.baselines.length, 2);
  const stop = snapshot.alerts.find(({ level }) => level === 'stop');
  const stopped = snapshot.sessions.find(({ id }) => id === stop?.sessionId);
  assert(stop && stopped?.stoppedEarly && snapshot.plan);
  assert((stopped.peakBpm ?? 0) > snapshot.plan.bpmCeiling);
  assert.equal(snapshot.intake.some(({ check }) => check === 'gap'), false);
  assert.deepEqual(new Set(snapshot.intake.map(({ check }) => check)), new Set(['complete', 'time-mismatch', 'duplicate', 'unknown-source']));
});

test('協助提醒不會額外開放運動週報或照護進度，混合兩類資訊的摘要需要兩項授權', async (t) => {
  const api = await fixture(t);
  const family = await api.login('family');
  const elder = await api.login('elder');
  await elder.action({ role: 'elder', action: 'report', note });
  await api.db.exec("update access_links set scopes = '{care-status,reminder-manage}' where account_id = 'family'");
  await family.request('/family/reminders');
  const careOnly = await family.snapshot();
  assert.equal(careOnly.familyCanViewCareStatus, true);
  assert.equal((await family.request<ChatResult>('/chat', { message: '照護進度' })).intent, 'status');
  assert.equal((await family.request<ChatResult>('/chat', { message: '運動時間' })).intent, 'scope');
  assert.equal(careOnly.task?.status, 'pending');
  assert.equal(careOnly.familyReportThrough, '');
  assert.equal(careOnly.scenarioSessionId, '');
  assert.equal(careOnly.versionSessionId, '');
  assert.equal(careOnly.plan, null);
  assert.deepEqual(careOnly.sessions, []);
  assert.deepEqual(careOnly.intake, []);
  assert.deepEqual(careOnly.agentLog, []);
  assert.deepEqual(careOnly.alerts, []);
  await api.db.exec("update access_links set scopes = '{exercise-summary,reminder-manage}' where account_id = 'family'");
  const exerciseOnly = await family.snapshot();
  assert.equal(exerciseOnly.familyCanViewCareStatus, false);
  assert.equal((await family.request<ChatResult>('/chat', { message: '照護進度' })).intent, 'scope');
  assert.equal(exerciseOnly.sessions.length, 24);
  assert.equal(exerciseOnly.task, null);
  assert.deepEqual(exerciseOnly.agentLog, []);
  assert.deepEqual(exerciseOnly.alerts, []);
  assert.doesNotMatch(JSON.stringify(exerciseOnly), /打電話關心|已電話關懷/);
});

test('家屬只收到運動與接續摘要，接收求助通知取決於本人選擇', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const family = await api.login('family');
  await elder.action({ role: 'elder', action: 'report', note });
  await elder.action({ role: 'elder', action: 'help' });
  const snapshot = await family.snapshot();
  assert.equal(snapshot.sessions.length, 24);
  assert(snapshot.sessions.every((session) => session.samples.length === 0 && !session.source));
  assert(snapshot.sessions.every((session) => session.avgBpm === null && session.before === null && session.avgMets > 0));
  assert.deepEqual(snapshot.baselines, []);
  assert(snapshot.agentLog.every(({ agent }) => agent === 'family'));
  assert.equal(snapshot.sessions.find(({ id }) => id === snapshot.scenarioSessionId)?.stopReason, 'heart-rate');
  assert.equal(snapshot.sessions.find(({ id }) => id === 'TSX-004')?.missingMinutes, 2);
  assert.equal((await elder.snapshot()).sessions.length, 24);
  assert.equal(snapshot.task?.status, 'pending');
  assert.equal(snapshot.task?.report, '');
  assert.equal(snapshot.help, null);
  assert.deepEqual(snapshot.versions, []);

  const familyLink = (await elder.relationships()).links.find((item) => item.account.id === family.account.id);
  assert(familyLink);
  await elder.request<RelationshipView>('/relationships/revoke', { linkId: familyLink.id });
  await connect(elder, family, true);
  assert.equal((await family.snapshot()).help?.status, 'notified');

  await family.request<RelationshipView>('/relationships/notifications', { enabled: false });
  assert.equal((await family.snapshot()).help, null);
  const updated = await family.request<RelationshipView>('/relationships/notifications', { enabled: true });
  assert.equal(updated.links.find(({ status }) => status === 'active')?.notifications, true);
  assert.equal((await family.snapshot()).help?.status, 'notified');
  await elder.request<ApiError>('/relationships/notifications', { enabled: true }, 403);
});

test('本人重送配戴回報時，只留下單一待辦與通知', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const care = await api.login('care');
  const body = { role: 'elder', action: 'report', note } satisfies ActionRequest;
  const first = await elder.action(body);
  assert.equal(first.task?.status, 'pending');
  assert.equal(first.task?.report, note);
  assert.match(first.task?.owner ?? '', /.+/);
  assert.match(first.task?.due ?? '', /.+/);
  assert.equal(first.help, null);
  assert.deepEqual(await elder.action(body), first);
  assert.equal((await care.snapshot()).timeline.filter(({ title }) => title === '已建立配戴確認待辦').length, 1);
});

test('API 拒絕跨角色操作、跳過回訪與不合法內容', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const family = await api.login('family');
  const care = await api.login('care');
  await elder.request<ApiError>('/actions', { role: 'elder', action: 'pretend' }, 400);
  await elder.request<ApiError>('/actions', { role: 'elder', action: 'report', note: '   ' }, 400);
  await elder.action({ role: 'elder', action: 'report', note });
  await family.request<ApiError>('/actions', { role: 'care', action: 'accept' }, 403);
  await family.request<ApiError>('/actions', { action: 'accept' }, 403);
  await family.request<ApiError>('/verify', { role: 'medical', versionId: 'v1', mode: 'original' }, 403);
  const disorder = await care.request<ApiError>('/actions', { role: 'care', action: 'close' }, 409);
  assert.match(disorder.error, /回訪/);
  assert.equal((await care.snapshot()).task?.status, 'pending');
});

test('居服員接手到回訪結案，醫療端可核對並具名記錄版本', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const care = await api.login('care');
  const medical = await api.login('medical');
  await elder.action({ role: 'elder', action: 'report', note });
  const accepted = await care.action({ role: 'care', action: 'accept' });
  assert.equal(accepted.task?.status, 'accepted');
  assert.deepEqual(accepted.versions, []);
  const medicalSnapshot = await medical.snapshot();
  const original = medicalSnapshot.versions.find(({ id }) => id === 'v1');
  const correction = medicalSnapshot.versions.find(({ previousId }) => previousId === original?.id);
  assert(original && correction);
  assert.equal(correction.sourceDigest, original.sourceDigest);
  assert.notEqual(correction.versionDigest, original.versionDigest);

  assert.equal((await care.action({ role: 'care', action: 'adjust' })).task?.status, 'adjusted');
  assert.equal((await care.action({ role: 'care', action: 'followup' })).task?.status, 'followup');
  const closed = await care.action({ role: 'care', action: 'close' });
  assert.equal(closed.task?.status, 'closed');

  const closedHistory = await medical.snapshot();
  assert.equal(closedHistory.versions.length, 5);
  for (const { id } of closedHistory.versions) {
    assert.deepEqual(await medical.verify(id, 'original'), {
      versionId: id, mode: 'original', sourceValid: true, versionValid: true,
    });
  }
  const checked = await medical.request<AuthorizedSnapshot>('/reviews', {
    versionId: 'v2', note: '已查閱第二版紀錄及缺測資料來源。',
  });
  assert.equal(checked.reviews?.[0].author.id, medical.account.id);
  assert.equal(checked.reviews?.[0].versionId, 'v2');
  assert(checked.reviews[0].recordedAt);
  assert.equal((await care.snapshot()).reviews, undefined);
});

test('兩種篡改副本分開查驗，歷史版本原樣保留', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const care = await api.login('care');
  const medical = await api.login('medical');
  await elder.action({ role: 'elder', action: 'report', note });
  await care.action({ role: 'care', action: 'accept' });
  const before = await medical.snapshot();
  const latest = before.versions[0];
  assert(latest);
  assert.deepEqual(await medical.verify(latest.id, 'source'), {
    versionId: latest.id, mode: 'source', sourceValid: false, versionValid: true,
  });
  assert.deepEqual(await medical.verify(latest.id, 'care'), {
    versionId: latest.id, mode: 'care', sourceValid: true, versionValid: false,
  });
  assert.deepEqual(await medical.snapshot(), before);
});

test('問答讀取授權中的紀錄且不自動送出求助或回報', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const family = await api.login('family');
  const coach = await api.login('coach');
  const explanation = await family.request<ChatResult>('/chat', { message: '今天運動完成了嗎？' });
  assert.equal(explanation.intent, 'record');
  assert.match(explanation.reply, /第 11 分鐘停下來/);
  assert.match(explanation.reply, /心跳好快、很喘/);
  assert.match(explanation.reply, /不是資料不見/);
  assert.equal((await elder.request<ChatResult>('/chat', { message: '我要求助' })).intent, 'help');
  assert.equal((await elder.request<ChatResult>('/chat', { message: '手環好像鬆了' })).intent, 'report');
  assert.equal((await family.request<ChatResult>('/chat', { message: '我可以看到什麼授權資料？' })).intent, 'scope');
  const unrelated = await family.request<ChatResult>('/chat', { message: '幫我寫一段推銷文案' });
  assert.equal(unrelated.intent, 'scope');
  assert.doesNotMatch(unrelated.reply, /王奶奶|20 分鐘/);
  await coach.request<ApiError>('/chat', { message: '回報' }, 403);
  const snapshot = await elder.snapshot();
  assert.equal(snapshot.task, null);
  assert.equal(snapshot.help, null);
});

test('主動求助等候居服接手，重設個案活動保留授權', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const care = await api.login('care');
  await elder.action({ role: 'elder', action: 'report', note });
  const requested = await elder.action({ role: 'elder', action: 'help' });
  assert.equal(requested.help?.status, 'notified');
  assert.equal(requested.task?.status, 'pending');
  assert.deepEqual(await elder.action({ role: 'elder', action: 'help' }), requested);
  const accepted = await care.action({ role: 'care', action: 'accept-help' });
  assert.equal(accepted.help?.status, 'accepted');
  assert.equal(accepted.task?.status, 'pending');
  await care.request<ApiError>('/actions', { action: 'reset' }, 403);
  const relationships = await elder.relationships();
  const reset = await elder.action({ role: 'elder', action: 'reset' });
  assert.equal(reset.task, null);
  assert.equal(reset.help, null);
  assert.deepEqual(await elder.relationships(), relationships);
});

test('居服員可登錄新場次，重設後回到原本 24 場', async (t) => {
  const api = await fixture(t);
  const care = await api.login('care');
  const family = await api.login('family');
  const coach = await api.login('coach');
  const elder = await api.login('elder');
  const draft = {
    date: '2026-12-08',
    time: '09:40',
    equipment: 'cycle',
    durationMinutes: 20,
    resistance: 2,
    rpm: 48,
    bpm: 96,
    rpe: 4,
    strength: null,
  };
  await coach.request<ApiError>('/sessions', { entries: [draft] }, 403);
  await care.request<ApiError>('/sessions', { entries: [] }, 400);
  const logged = await care.request<AuthorizedSnapshot>('/sessions', { entries: [draft] });
  assert.equal(logged.sessions.length, 25);
  const familyView = (await family.snapshot()).sessions.find((item) => item.date === '2026-12-08');
  assert(familyView);
  assert.equal(familyView.time, '09:40');
  assert.equal(familyView.durationMinutes, 20);
  assert.equal(familyView.samples.length, 0);
  assert.equal(familyView.avgBpm, null);
  const coachView = (await coach.snapshot()).sessions.find((item) => item.id === 'TSX-014');
  assert(coachView);
  assert.equal(coachView.avgBpm, 96);
  assert.equal(coachView.samples.length, 1);
  assert.equal(coachView.samples[0]?.bpm, 96);
  assert.match(coachView.source, /人工單點/);
  const elderView = await elder.snapshot();
  assert.equal(elderView.scenarioSessionId, 'TSX-014');
  const gap = { ...draft, time: '11:00', bpm: null };
  const gapLogged = await care.request<AuthorizedSnapshot>('/sessions', { entries: [gap] });
  assert.equal(gapLogged.scenarioSessionId, 'TSX-015');
  const gapIntake = gapLogged.intake.find((item) => item.sessionId === 'TSX-015');
  assert.equal(gapIntake?.check, 'gap');
  const gapSession = (await coach.snapshot()).sessions.find((item) => item.id === 'TSX-015');
  assert(gapSession);
  assert.equal(gapSession.durationMinutes, 20);
  assert.equal(gapSession.missingMinutes, 20);
  assert.equal(gapSession.samples.length, 0);
  await care.request<ApiError>('/sessions', { entries: [draft] }, 409);
  assert.equal((await care.snapshot()).sessions.length, 26);
  const reset = await elder.action({ role: 'elder', action: 'reset' });
  assert.equal(reset.sessions.length, 24);
  assert.equal(reset.sessions.some((item) => item.date === '2026-12-08'), false);
});

const loggedDraft = {
  date: '2026-12-08', time: '09:40', equipment: 'cycle', durationMinutes: 20,
  resistance: 2, rpm: 48, bpm: 96, rpe: 4, strength: null,
};

test('居服員替陳伯伯登錄的場次，教練只會在陳伯伯的紀錄看到', async (t) => {
  const api = await rosterFixture(t);
  const care = await api.login('care');
  const coach = await api.login('coach');
  const body = { entries: [loggedDraft] };
  const before = await coach.request<AuthorizedSnapshot>('/demo?caseId=CP-002');
  await care.request<ApiError>('/sessions?caseId=CP-011', body, 403);
  await care.request<AuthorizedSnapshot>('/sessions?caseId=CP-002', body);
  for (const id of ['CP-001', 'CP-002', 'CP-004']) {
    const view = await coach.request<AuthorizedSnapshot>('/demo?caseId=' + id);
    const logged = view.sessions.find(({ date, time }) => date === loggedDraft.date && time === loggedDraft.time);
    assert.equal(Boolean(logged), id === 'CP-002');
    if (logged) {
      assert.equal(view.scenarioSessionId, logged.id);
      assert.equal(view.versionSessionId, before.scenarioSessionId);
      assert.equal(logged.samples.length, 1);
    } else {
      assert.equal(view.scenarioSessionId, view.versionSessionId);
    }
  }
});

async function count(db: Db, table: string) {
  const [row] = await db.query<{ n: number }>(`select count(*) as n from ${table}`);
  return row.n;
}

test('關掉 app 再用同一個資料庫重建，資料還在而且每一版仍可驗證', async (t) => {
  const first = await fixture(t);
  const elder = await first.login('elder');
  const care = await first.login('care');
  await care.request('/sessions', { entries: [loggedDraft] });
  await elder.action({ role: 'elder', action: 'report', note });
  await care.action({ role: 'care', action: 'accept' });
  await first.stop();

  const second = await fixture(t, undefined, first.db);
  const medical = await second.login('medical');
  const own = await (await second.login('care')).snapshot();
  assert.equal(own.sessions.length, 25);
  assert.equal(own.task?.status, 'accepted');
  assert.equal(own.timeline.length, 4);
  assert.equal(own.agentLog.length, 13 + 3);
  const snapshot = await medical.snapshot();
  assert.equal(snapshot.versions.length, 2);
  assert.equal(snapshot.versions[0].time, '2026-11-19T09:00:00+08:00');
  for (const { id } of snapshot.versions) {
    assert.deepEqual(await medical.verify(id, 'original'), {
      versionId: id, mode: 'original', sourceValid: true, versionValid: true,
    });
  }
});

test('重建後 reset 仍回 24 場，而且換新的 salt', async (t) => {
  const first = await fixture(t);
  const medical = await first.login('medical');
  const before = (await medical.snapshot()).versions[0].sourceDigest;
  await first.stop();

  const second = await fixture(t, undefined, first.db);
  const elder2 = await second.login('elder');
  const medical2 = await second.login('medical');
  // 授權已入庫：重建後 medical 的連結還在，不能再邀請一次（會是 409）
  await elder2.request<ApiError>('/relationships/invite', { accountId: 'medical', days: 7 }, 409);
  const reset = await elder2.action({ role: 'elder', action: 'reset' });
  assert.equal(reset.sessions.length, 24);
  const after = (await medical2.snapshot()).versions;
  assert.equal(after.length, 1);
  assert.notEqual(after[0].sourceDigest, before);
  // 資料庫裡的 salt 也要換掉，否則新版本的雜湊驗不過
  assert.deepEqual(await medical2.verify('v1', 'original'), {
    versionId: 'v1', mode: 'original', sourceValid: true, versionValid: true,
  });
});

test('空庫才種子：兩個 seedCase 同時執行仍只有一份種子', async (t) => {
  const db = await openTestDb(t);
  await Promise.all([seedCase(db, Date.now), seedCase(db, Date.now)]);
  assert.equal(await count(db, 'profiles'), 8);
  assert.equal(await count(db, 'exercise_sessions'), 24);
  assert.equal(await count(db, 'timeline_events'), 1);
  assert.equal(await count(db, 'agent_log_entries'), 13);
  assert.equal(await count(db, 'record_versions'), 1);
  assert.equal(await count(db, 'access_links'), 4);
});

const startupTables = [
  'cases', 'case_state', 'access_seed', 'profiles', 'exercise_sessions', 'extra_intake', 'extra_alerts',
  'timeline_events', 'agent_log_entries', 'record_versions', 'care_tasks', 'help_requests',
  'access_links', 'access_invitations', 'reviews', 'case_medications', 'medication_logs',
];

test('沒種子的資料庫 createApp 會 reject、訊息指向 db:seed，而且什麼都沒寫', async (t) => {
  const db = await openTestDb(t);
  const { authenticator } = fakeAuthenticator();
  await assert.rejects(createApp({ db, authenticator }), /db:seed/);
  for (const table of startupTables) assert.equal(await count(db, table), 0, table);
});

test('沒種子的資料庫，createDemo 與 createAccess 各自 reject，訊息指向 db:seed', async (t) => {
  const db = await openTestDb(t);
  await assert.rejects(createAccess(db, Date.now), /db:seed/);
  await assert.rejects(createDemo({ db, now: Date.now }), /db:seed/);
});

test('啟動不寫入：createApp 之後各表筆數和種子完成時完全相同', async (t) => {
  const db = await openTestDb(t);
  await seedCase(db, Date.now);
  const before = await Promise.all(startupTables.map((table) => count(db, table)));
  assert.deepEqual(before.slice(2, 4), [1, 8]);
  const { authenticator } = fakeAuthenticator();
  await createApp({ db, authenticator });
  await createApp({ db, authenticator });
  assert.deepEqual(await Promise.all(startupTables.map((table) => count(db, table))), before);
});

test('seedCase 重跑不改已有資料：salt 與授權 id 不變，回傳都是沒寫入', async (t) => {
  const db = await openTestDb(t);
  const first = await seedCase(db, Date.now);
  assert.deepEqual(first, { profiles: 8, demo: true, access: true });
  const snapshot = async () => [
    await db.query('select salt from case_state'),
    await db.query('select id from access_links order by seq'),
  ];
  const before = await snapshot();
  assert.deepEqual(await seedCase(db, Date.now), { profiles: 0, demo: false, access: false });
  assert.deepEqual(await snapshot(), before);
});

test('資料庫內的場次被改，查驗要偵測到', async (t) => {
  const api = await fixture(t);
  const medical = await api.login('medical');
  assert.equal((await medical.verify('v1', 'original')).sourceValid, true);
  await api.db.query(
    `update exercise_sessions set body = replace(body, '"durationMinutes":11', '"durationMinutes":12') where id = 'TSX-012'`,
  );
  assert.equal((await medical.verify('v1', 'original')).sourceValid, false);
});

test('寫入中途失敗整批回滾', async (t) => {
  const real = await openTestDb(t);
  const failing = (target: Db): Db => ({
    ...target,
    query: (sql, params) => /insert into extra_alerts/.test(sql)
      ? Promise.reject(new Error('boom'))
      : target.query(sql, params),
  });
  const db: Db = {
    ...failing(real),
    transaction: (fn) => real.transaction((tx) => fn(failing(tx))),
  };
  const api = await fixture(t, undefined, db);
  const care = await api.login('care');
  await care.request<ApiError>('/sessions', { entries: [{ ...loggedDraft, bpm: 130 }] }, 500);
  assert.equal((await care.snapshot()).sessions.length, 24);
  assert.equal(await count(real, 'exercise_sessions'), 24);
  assert.equal(await count(real, 'extra_intake'), 0);
});

const fixedNow = () => Date.parse('2026-12-09T08:00:00+08:00');

test('重建 app 後授權還在：接受的連結、撤回、通知開關、未接受的邀請逐項相同', async (t) => {
  const first = await fixture(t, fixedNow);
  const elder = await first.login('elder');
  const family = await first.login('family');
  const familyLink = (await elder.relationships()).links.find((item) => item.account.id === family.account.id);
  assert(familyLink);
  await elder.request<RelationshipView>('/relationships/revoke', { linkId: familyLink.id });
  await connect(elder, family, true);
  await family.request<RelationshipView>('/relationships/notifications', { enabled: false });
  const coachLink = (await elder.relationships()).links.find((item) => item.account.id === 'coach');
  assert(coachLink);
  await elder.request<RelationshipView>('/relationships/revoke', { linkId: coachLink.id });
  await invite(elder, 'coach');
  const before = await elder.relationships();
  assert.equal(before.invitations.filter(({ status }) => status === 'pending').length, 1);
  await first.stop();

  const second = await fixture(t, fixedNow, first.db);
  const elder2 = await second.login('elder');
  assert.deepEqual(await elder2.relationships(), before);
  const family2 = await second.login('family');
  assert.equal((await family2.relationships()).links.find(({ status }) => status === 'active')?.notifications, false);
  assert.equal((await (await second.login('medical')).snapshot()).versions.length, 1);
});

test('重建後不重複種子：連結仍是 4 筆', async (t) => {
  const first = await fixture(t);
  assert.equal(await count(first.db, 'access_links'), 4);
  await first.stop();
  const second = await fixture(t, undefined, first.db);
  assert.equal(await count(second.db, 'access_links'), 4);
  assert.equal((await (await second.login('elder')).relationships()).links.length, 4);
});

test('重建 app 後（同一個資料庫）profiles 仍是 8 筆，登入照常', async (t) => {
  const first = await fixture(t);
  assert.equal(await count(first.db, 'profiles'), 8);
  await first.stop();
  const second = await fixture(t, undefined, first.db);
  assert.equal(await count(second.db, 'profiles'), 8);
  assert.equal((await (await second.login('elder')).snapshot()).sessions.length, 24);
  assert.equal((await second.login('care')).account.name, '林怡君');
});

test('帳號目錄來自 profiles：醫療帳號改成別的機構後重建 app，個案本人不能邀請他', async (t) => {
  const first = await fixture(t);
  await first.stop();
  await first.db.query(`update profiles set organization = '別的機構' where id = 'medical'`);
  const second = await fixture(t, undefined, first.db);
  const elder = await second.login('elder');
  await elder.request<ApiError>('/relationships/invite', { accountId: 'medical', days: 7 }, 404);
  const view = await elder.relationships();
  assert.deepEqual(view.directory.map(({ id }) => id).sort(), ['care', 'care-b', 'coach', 'coach-b', 'family', 'medical', 'medical-b']);
  assert.equal(view.directory.find(({ id }) => id === 'medical')?.organization, '別的機構');
  // 對照：機構沒變的同事照常可以邀請（先撤回再邀請）
  const coachLink = view.links.find((item) => item.account.id === 'coach');
  assert(coachLink);
  await elder.request<RelationshipView>('/relationships/revoke', { linkId: coachLink.id });
  assert((await invite(elder, 'coach')).code);
});

test('帳號目錄每次操作都讀 profiles：不重建 app，醫療帳號改成別的機構後立刻不能被邀請', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  await api.db.query(`update profiles set organization = '別的機構' where id = 'medical'`);
  await elder.request<ApiError>('/relationships/invite', { accountId: 'medical', days: 7 }, 404);
  const view = await elder.relationships();
  assert.equal(view.directory.find(({ id }) => id === 'medical')?.organization, '別的機構');
});

test('撤回後重建 app，被撤回的帳號讀個案仍是 403', async (t) => {
  const first = await fixture(t);
  const elder = await first.login('elder');
  const coach = await first.login('coach');
  await coach.snapshot();
  const link = (await elder.relationships()).links.find((item) => item.account.id === coach.account.id);
  assert(link);
  await elder.request<RelationshipView>('/relationships/revoke', { linkId: link.id });
  await coach.request<ApiError>('/demo', undefined, 403);
  await first.stop();

  const second = await fixture(t, undefined, first.db);
  await (await second.login('coach')).request<ApiError>('/demo', undefined, 403);
  assert.equal((await (await second.login('care')).snapshot()).sessions.length, 24);
});

test('接受邀請半途失敗整批回滾：邀請仍是 pending，沒有新連結', async (t) => {
  const real = await openTestDb(t);
  let failing = false;
  const guard = (target: Db): Db => ({
    ...target,
    query: (sql, params) => failing && /insert into access_links/.test(sql)
      ? Promise.reject(new Error('boom'))
      : target.query(sql, params),
  });
  const db: Db = {
    ...guard(real),
    transaction: (fn) => real.transaction((tx) => fn(guard(tx))),
  };
  const api = await fixture(t, undefined, db);
  const elder = await api.login('elder');
  const medical = await api.login('medical');
  await revokeActive(elder, 'medical');
  const { code, id } = await invite(elder, medical.account.id);
  failing = true;
  await medical.request<ApiError>('/relationships/accept', { code, notifications: false }, 500);
  failing = false;
  assert.equal(await count(real, 'access_links'), 4);
  const view = await elder.relationships();
  assert.equal(view.invitations.find((item) => item.id === id)?.status, 'pending');
  await medical.request<ApiError>('/demo', undefined, 403);
  // 失敗沒有燒掉邀請碼，之後可以正常接受
  await medical.request<RelationshipView>('/relationships/accept', { code, notifications: false });
  assert.equal((await medical.snapshot()).versions.length, 1);
});

test('具名紀錄重送同內容回 409 只留一筆，重建後還在，reset 清空後可再寫入', async (t) => {
  const first = await fixture(t);
  const medical = await first.login('medical');
  const body = { versionId: 'v1', note: '已查閱第一版紀錄。' };
  const created = await medical.request<AuthorizedSnapshot>('/reviews', body);
  assert.equal(created.reviews?.length, 1);
  assert.ok(created.reviews?.[0].versionDigest);
  await medical.request<ApiError>('/reviews', body, 409);
  assert.equal(await count(first.db, 'reviews'), 1);
  await first.stop();

  const second = await fixture(t, undefined, first.db);
  const medical2 = await second.login('medical');
  const kept = (await medical2.snapshot()).reviews;
  assert.deepEqual(kept, created.reviews);
  const elder2 = await second.login('elder');
  await elder2.action({ role: 'elder', action: 'reset' });
  assert.deepEqual((await medical2.snapshot()).reviews, []);
  assert.equal(await count(second.db, 'reviews'), 0);
  const rewritten = await medical2.request<AuthorizedSnapshot>('/reviews', body);
  assert.equal(rewritten.reviews?.length, 1);
});

test('具名紀錄：檢查版本存在與寫入在同一個交易，reset 不會插在中間', async (t) => {
  const real = await openTestDb(t);
  let reset: (() => Promise<unknown>) | undefined;
  // 只攔外層 db：舊寫法在交易外寫入，攔得到；寫在上鎖交易內的 tx 不經過這裡
  const db: Db = {
    ...real,
    query: async (sql, params) => {
      if (reset && /insert into reviews/.test(sql)) {
        const run = reset;
        reset = undefined;
        await run();
      }
      return real.query(sql, params);
    },
  };
  const api = await fixture(t, undefined, db);
  const elder = await api.login('elder');
  const care = await api.login('care');
  const medical = await api.login('medical');
  await elder.action({ role: 'elder', action: 'report', note });
  await care.action({ role: 'care', action: 'accept' });
  assert((await medical.snapshot()).versions.some(({ id }) => id === 'v2'));
  reset = () => elder.action({ role: 'elder', action: 'reset' });
  const written = await medical.request<AuthorizedSnapshot>('/reviews', { versionId: 'v2', note: '已查閱第二版。' });
  const after = await medical.snapshot();
  const versionIds = new Set(after.versions.map(({ id }) => id));
  assert(written.reviews?.every(({ versionId }) => versionIds.has(versionId)));
  assert(after.reviews?.every(({ versionId }) => versionIds.has(versionId)));
  assert.equal(await count(real, 'reviews'), after.reviews?.length);
});

test('具名紀錄：十筆並行都成功且都寫入（需要 TEST_DATABASE_URL）', onlyPostgres, async (t) => {
  const api = await fixture(t);
  const medical = await api.login('medical');
  await Promise.all(Array.from({ length: 10 }, (_, index) =>
    medical.request<AuthorizedSnapshot>('/reviews', { versionId: 'v1', note: `第 ${index} 筆查閱` })));
  assert.equal((await medical.snapshot()).reviews?.length, 10);
});

test('居服員連結在回報的交易開始前被撤回：回 409，什麼都不寫', async (t) => {
  const real = await openTestDb(t);
  let beforeTransaction: (() => Promise<unknown>) | undefined;
  // 舊寫法先檢查、後開交易：在開交易前撤回，檢查已經過了；新寫法的檢查在交易裡
  const db: Db = {
    ...real,
    transaction: async (fn) => {
      const run = beforeTransaction;
      beforeTransaction = undefined;
      await run?.();
      return real.transaction(fn);
    },
  };
  const api = await fixture(t, undefined, db);
  const elder = await api.login('elder');
  const careLink = (await elder.relationships()).links.find((item) => item.account.id === 'care');
  assert(careLink);
  const before = await elder.snapshot();
  beforeTransaction = () => elder.request<RelationshipView>('/relationships/revoke', { linkId: careLink.id });
  const refused = await elder.request<ApiError>('/actions', { role: 'elder', action: 'report', note }, 409);
  assert.match(refused.error, /居服員/);
  const after = await elder.snapshot();
  assert.equal(after.task, null);
  assert.equal(after.timeline.length, before.timeline.length);
  assert.equal(await count(real, 'timeline_events'), 1);
});

// 在下一個交易開始之前先跑 arm 給的函式一次（只觸發一次）：模擬別人插在「交易外檢查」和「交易開始」之間
function beforeNextTransaction(real: Db) {
  let pending: (() => Promise<unknown>) | undefined;
  const db: Db = {
    ...real,
    transaction: async (fn) => {
      const run = pending;
      pending = undefined;
      await run?.();
      return real.transaction(fn);
    },
  };
  return { db, arm: (run: () => Promise<unknown>) => { pending = run; } };
}

test('具名紀錄：版本檢查在上鎖的交易內，交易開始前被 reset 掉的版本回 404 且不寫入', async (t) => {
  const real = await openTestDb(t);
  const hook = beforeNextTransaction(real);
  const api = await fixture(t, undefined, hook.db);
  const elder = await api.login('elder');
  const care = await api.login('care');
  const medical = await api.login('medical');
  await elder.action({ role: 'elder', action: 'report', note });
  await care.action({ role: 'care', action: 'accept' });
  assert((await medical.snapshot()).versions.some(({ id }) => id === 'v2'));
  hook.arm(() => elder.action({ role: 'elder', action: 'reset' }));
  await medical.request<ApiError>('/reviews', { versionId: 'v2', note: '已查閱第二版。' }, 404);
  assert.equal(await count(real, 'reviews'), 0);
});

test('具名紀錄：交易開始前醫療連結被撤回，交易內再查一次，回 403 且不寫入', async (t) => {
  const real = await openTestDb(t);
  const hook = beforeNextTransaction(real);
  const api = await fixture(t, undefined, hook.db);
  const elder = await api.login('elder');
  const medical = await api.login('medical');
  const link = (await elder.relationships()).links.find((item) => item.account.id === medical.account.id);
  assert(link);
  hook.arm(() => elder.request<RelationshipView>('/relationships/revoke', { linkId: link.id }));
  await medical.request<ApiError>('/reviews', { versionId: 'v1', note: '已查閱第一版。' }, 403);
  assert.equal(await count(real, 'reviews'), 0);
});

test('登錄場次：交易開始前居服員連結被撤回，交易內再查一次，回 403 且場次仍是 24', async (t) => {
  const real = await openTestDb(t);
  const hook = beforeNextTransaction(real);
  const api = await fixture(t, undefined, hook.db);
  const elder = await api.login('elder');
  const care = await api.login('care');
  const link = (await elder.relationships()).links.find((item) => item.account.id === 'care');
  assert(link);
  hook.arm(() => elder.request<RelationshipView>('/relationships/revoke', { linkId: link.id }));
  await care.request<ApiError>('/sessions', { entries: [loggedDraft] }, 403);
  assert.equal(await count(real, 'exercise_sessions'), 24);
});

test('居服員動作：交易開始前連結被撤回，交易內再查一次，接手回 403 且待辦狀態沒變', async (t) => {
  const real = await openTestDb(t);
  const hook = beforeNextTransaction(real);
  const api = await fixture(t, undefined, hook.db);
  const elder = await api.login('elder');
  const care = await api.login('care');
  await elder.action({ role: 'elder', action: 'report', note });
  const link = (await elder.relationships()).links.find((item) => item.account.id === 'care');
  assert(link);
  hook.arm(() => elder.request<RelationshipView>('/relationships/revoke', { linkId: link.id }));
  await care.request<ApiError>('/actions', { role: 'care', action: 'accept' }, 403);
  assert.equal((await elder.snapshot()).task?.status, 'pending');
});

test('守衛：app.ts 寫入個案資料只經過 demo 與 access，addReview 只出現在 withCase 的 callback 內', async () => {
  const source = await readFile(fileURLToPath(new URL('./app.ts', import.meta.url)), 'utf8');
  const writers = /\b(addReview|insertLink|insertInvite|setLinkRevoked|setLinkNotifications|setLinkScopes|setInviteStatus|saveDemo|resetDemo|seedDemo|seedDemoIn|seedAccess|seedAccessIn)\s*\(/g;
  const inside = (start: number, from: number) => {
    // 從 demo.withCase( 的左括號起算，找到配對的右括號
    let depth = 0;
    for (let index = from; index < source.length; index += 1) {
      if (source[index] === '(') depth += 1;
      if (source[index] === ')' && --depth === 0) return start > from && start < index;
    }
    return false;
  };
  const withCases = [...source.matchAll(/demo\.withCase\(/g)].map((match) => match.index + match[0].length - 1);
  assert(withCases.length > 0);
  const calls = [...source.matchAll(writers)];
  assert(calls.some(({ 1: name }) => name === 'addReview'));
  for (const call of calls) {
    const allowed = call[1] === 'addReview' && withCases.some((from) => inside(call.index, from));
    assert(allowed, `app.ts 不得直接呼叫 ${call[1]}（位置 ${call.index}）；個案資料的寫入要走 demo.apply、demo.recordSessions、demo.withCase 與 access`);
  }
  assert.doesNotMatch(source, /\bdb\.(query|transaction)\(/, 'app.ts 不得直接對 db 下 query 或開交易');
});

test('caseId 只用 createAccess 收到的那一個：接受邀請建立的連結屬於該個案', async (t) => {
  const db = await openTestDb(t);
  await seedCase(db, fixedNow, 'CP-002');
  const access = await createAccess(db, fixedNow, 'CP-002');
  const owner = await access.accountForAuthUser(authUserOf('elder'));
  // 陳伯伯的種子已含醫療人員，改邀尚未掛上的家屬，確認連結記在 CP-002
  const family = await access.accountForAuthUser(authUserOf('family'));
  assert(owner && family);
  const issued = await access.issue(owner, family.id, 7);
  const code = issued.invitations.find((item) => item.code)?.code;
  assert(code);
  const accepted = await access.accept(family, code, false);
  assert.deepEqual(accepted.links.map(({ caseId }) => caseId), ['CP-002']);
  assert.equal((await access.activeLink(family.id))?.caseId, 'CP-002');
});

test('兩個寫入並行都成功且不重複（需要 TEST_DATABASE_URL）', onlyPostgres, async (t) => {
  const api = await fixture(t);
  const care = await api.login('care');
  const other = { ...loggedDraft, date: '2026-12-07' };
  await Promise.all([
    care.request('/sessions', { entries: [loggedDraft] }),
    care.request('/sessions', { entries: [other] }),
  ]);
  assert.equal((await care.snapshot()).sessions.length, 26);
});

test('查驗和寫入、reset 串行：個案鎖放開前不回應（需要 TEST_DATABASE_URL）', onlyPostgres, async (t) => {
  const api = await fixture(t);
  const medical = await api.login('medical');
  let request!: Promise<VerifyResult>;
  let early = false;
  await api.db.transaction(async (tx) => {
    await lockCase(tx, 'CP-001');
    request = medical.verify('v1', 'original');
    early = await Promise.race([
      request.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 300)),
    ]);
  });
  assert.equal(early, false, '鎖還沒放開，查驗不該回來');
  assert.deepEqual(await request, {
    versionId: 'v1', mode: 'original', sourceValid: true, versionValid: true,
  });
});

test('含 NUL 或不成對代理字元的輸入被拒絕', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  await elder.request<ApiError>('/actions', { role: 'elder', action: 'report', note: '手環\u0000鬆了' }, 400);
  await elder.request<ApiError>('/actions', { role: 'elder', action: 'report', note: '手環\ud800鬆了' }, 400);
});

test('B7：醫療人員撤除 exercise-summary（僅留 version-verify）時 /api/demo 與 /api/cases 嚴格遮蔽', async (t) => {
  const api = await fixture(t);
  const medical = await api.login('medical');
  await api.db.query(
    `update access_links set scopes = $1 where case_id = 'CP-001' and account_id = 'medical'`,
    [['version-verify']],
  );
  const snap = await medical.snapshot();
  assert.deepEqual(snap.sessions, []);
  assert.equal(snap.plan, null);
  assert.deepEqual(snap.intake, []);
  assert.deepEqual(snap.alerts, []);
  assert.deepEqual(snap.agentLog, []);
  assert.ok(snap.versions.length >= 1);
  assert.ok(Array.isArray(snap.reviews));

  const { cases } = await medical.request<{ cases: CaseSummary[] }>('/cases');
  const cp001 = cases.find((item) => item.id === 'CP-001');
  assert(cp001);
  assert.equal(cp001.risk, 'safe');
  assert.deepEqual(cp001.riskReasons, []);
});

test('C10–C12：覆核綁定雜湊與筆數快照、補登歷史場次觸發新紀錄提醒、非展示模式停用 reset', async (t) => {
  const api = await fixture(t);
  const medical = await api.login('medical');
  const care = await api.login('care');

  const reviewed = await medical.request<AuthorizedSnapshot>('/reviews', {
    versionId: 'v1',
    note: '已確認第一版資料與雜湊。',
  });
  const rev = reviewed.reviews?.[0];
  assert(rev);
  assert.equal(rev.versionDigest, reviewed.versions[0].versionDigest);
  assert.equal(rev.sessionCount, reviewed.sessions.length);
  assert.equal(rev.medLogCount, reviewed.medicationLogs?.length ?? 0);
  assert.equal(reviewed.newRecordsSinceReview, undefined);

  // 居服員補登歷史日期場次後，覆核提醒須精準偵測新紀錄
  await care.request('/sessions', {
    entries: [{ ...loggedDraft, date: '2026-10-15', time: '09:15' }],
  });
  const afterSession = await medical.snapshot();
  assert.deepEqual(afterSession.newRecordsSinceReview, { sessions: 1, medicationLogs: 0 });

  // 非展示模式（demoSwitch=false）停用 reset
  const { authenticator } = fakeAuthenticator();
  const prodApp = await createApp({ db: api.db, authenticator, demoSwitch: false });
  const elderToken = 'test:' + authUserOf('elder');
  const resetRes = await prodApp.handle(new Request('http://127.0.0.1/api/actions', {
    method: 'POST',
    headers: { host: '127.0.0.1', 'content-type': 'application/json', authorization: `Bearer ${elderToken}` },
    body: JSON.stringify({ role: 'elder', action: 'reset' }),
  }));
  assert.equal(resetRes.status, 403);
});

test('D15：CP-001 補登第一筆新場次進件編號為 INT-06（不與種子 INT-05 碰撞）', async (t) => {
  const api = await fixture(t);
  const care = await api.login('care');
  const updated = await care.request<AuthorizedSnapshot>('/sessions', {
    entries: [{ ...loggedDraft, date: '2026-11-20', time: '10:00' }],
  });
  const intakeIds = updated.intake.map((item) => item.id);
  assert.equal(new Set(intakeIds).size, intakeIds.length, 'intake ID 不得重複');
  assert.ok(intakeIds.includes('INT-06'), `預期包含 INT-06，實際為 ${intakeIds.join(', ')}`);
});
