import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { demoProfiles } from '../access.js';
import {
  checkLogins, databaseTarget, defaultPasswords, ensureAuthUsers, isLocalDatabaseUrl, isLocalUrl, passwordSource, type PasswordFor,
} from './auth-users.js';

const url = 'http://127.0.0.1:54321';
const secretKey = 'sb_secret_TESTSECRET';
const publishableKey = 'sb_publishable_test';

const onlySupabase = {
  skip: process.env.TEST_SUPABASE_URL && process.env.TEST_SUPABASE_SECRET_KEY && process.env.TEST_SUPABASE_PUBLISHABLE_KEY
    ? false
    : '沒有 TEST_SUPABASE_URL、TEST_SUPABASE_SECRET_KEY、TEST_SUPABASE_PUBLISHABLE_KEY，需要真的 Supabase',
};

const jwt = (sub: string) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'ES256' })}.${part({ sub })}.signature`;
};

type Call = { method: string; path: string; headers: Headers; body: Record<string, unknown> | null };
type User = { email: string; password: string };

/** 假的 Supabase：記下每次呼叫，用記憶體裡的使用者表回應 admin API 與密碼登入。 */
function fakeSupabase(options: { getStatus?: number; postStatus?: number; tokenSub?: (id: string) => string } = {}) {
  const users = new Map<string, User>();
  const calls: Call[] = [];
  const impl: typeof fetch = async (input, init) => {
    const { pathname, search } = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body: Record<string, unknown> | null = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ method, path: pathname + search, headers: new Headers(init?.headers), body });
    const id = /\/admin\/users\/(.+)$/.exec(pathname)?.[1];
    if (pathname.endsWith('/token')) {
      const found = [...users.entries()].find(([, user]) => user.email === body?.email && user.password === body?.password);
      return found
        ? Response.json({ access_token: jwt(options.tokenSub?.(found[0]) ?? found[0]) })
        : Response.json({ error_code: 'invalid_credentials' }, { status: 400 });
    }
    if (method === 'GET' && id) {
      if (options.getStatus) return new Response('', { status: options.getStatus });
      return new Response('{}', { status: users.has(id) ? 200 : 404 });
    }
    if (method === 'PUT' && id) {
      users.set(id, { email: String(body?.email), password: String(body?.password) });
      return new Response('{}', { status: 200 });
    }
    if (method === 'POST') {
      if (options.postStatus) return Response.json({ msg: 'email exists' }, { status: options.postStatus });
      users.set(String(body?.id), { email: String(body?.email), password: String(body?.password) });
      return new Response('{}', { status: 200 });
    }
    return new Response('', { status: 500 });
  };
  return { users, calls, impl };
}

const passwordFor: PasswordFor = (username) => `pw-for-${username}-1234`;
const one = [demoProfiles[2]];

test('帳號不存在：先 GET 再 POST，內文的 id、email、password 正確，帶 secret key 的兩個標頭', async () => {
  const fake = fakeSupabase();
  const results = await ensureAuthUsers({ url, secretKey, passwordFor, profiles: one, fetch: fake.impl });
  assert.deepEqual(results, [{ username: 'care', outcome: 'created' }]);
  assert.deepEqual(fake.calls.map(({ method, path }) => [method, path]), [
    ['GET', `/auth/v1/admin/users/${one[0].authUserId}`],
    ['POST', '/auth/v1/admin/users'],
  ]);
  assert.deepEqual(fake.calls[1].body, {
    id: one[0].authUserId, email: 'care@careproof.test', password: 'pw-for-care-1234', email_confirm: true,
  });
  for (const { headers } of fake.calls) {
    assert.equal(headers.get('apikey'), secretKey);
    assert.equal(headers.get('authorization'), 'Bearer ' + secretKey);
  }
});

test('帳號已存在：GET 後 PUT，設定 email、password、email_confirm 與解除停權，不 POST', async () => {
  const fake = fakeSupabase();
  fake.users.set(one[0].authUserId, { email: 'old@careproof.test', password: 'old' });
  const results = await ensureAuthUsers({ url: url + '/', secretKey, passwordFor, profiles: one, fetch: fake.impl });
  assert.deepEqual(results, [{ username: 'care', outcome: 'updated' }]);
  assert.deepEqual(fake.calls.map(({ method }) => method), ['GET', 'PUT']);
  assert.equal(fake.calls[1].path, `/auth/v1/admin/users/${one[0].authUserId}`);
  assert.deepEqual(fake.calls[1].body, {
    email: 'care@careproof.test', password: 'pw-for-care-1234', email_confirm: true, ban_duration: 'none',
  });
});

test('每個帳號用 passwordFor(username) 的密碼；重跑兩次，第二次全是 updated 且不多建帳號', async () => {
  const fake = fakeSupabase();
  const first = await ensureAuthUsers({ url, secretKey, passwordFor, profiles: demoProfiles, fetch: fake.impl });
  assert(first.every(({ outcome }) => outcome === 'created'));
  const second = await ensureAuthUsers({ url, secretKey, passwordFor, profiles: demoProfiles, fetch: fake.impl });
  assert.deepEqual(second.map(({ username }) => username), demoProfiles.map(({ username }) => username));
  assert(second.every(({ outcome }) => outcome === 'updated'));
  assert.equal(fake.users.size, demoProfiles.length);
  for (const profile of demoProfiles) {
    assert.deepEqual(fake.users.get(profile.authUserId), {
      email: `${profile.username}@careproof.test`, password: passwordFor(profile.username),
    });
  }
});

test('GET 回 500：丟錯，含狀態碼與帳號，不含密碼與金鑰，也不繼續建立', async () => {
  const fake = fakeSupabase({ getStatus: 500 });
  await assert.rejects(
    ensureAuthUsers({ url, secretKey, passwordFor, profiles: one, fetch: fake.impl }),
    (error: unknown) => {
      assert(error instanceof Error);
      assert(error.message.includes('500') && error.message.includes('care'), error.message);
      assert(!error.message.includes(secretKey) && !error.message.includes(passwordFor('care')), error.message);
      return true;
    },
  );
  assert.deepEqual(fake.calls.map(({ method }) => method), ['GET']);
});

test('POST 回 422（email 被別人佔用）：丟錯，訊息不含密碼與金鑰，不刪任何帳號', async () => {
  const fake = fakeSupabase({ postStatus: 422 });
  await assert.rejects(
    ensureAuthUsers({ url, secretKey, passwordFor, profiles: one, fetch: fake.impl }),
    (error: unknown) => {
      assert(error instanceof Error);
      assert(error.message.includes('422') && error.message.includes('care'), error.message);
      assert(!error.message.includes(secretKey) && !error.message.includes(passwordFor('care')), error.message);
      return true;
    },
  );
  assert(!fake.calls.some(({ method }) => method === 'DELETE'));
});

test('PUT 回非 200 也丟錯，訊息不含密碼', async () => {
  const fake = fakeSupabase();
  fake.users.set(one[0].authUserId, { email: 'x', password: 'y' });
  const failingPut: typeof fetch = async (input, init) =>
    init?.method === 'PUT' ? new Response('', { status: 403 }) : fake.impl(input, init);
  await assert.rejects(
    ensureAuthUsers({ url, secretKey, passwordFor, profiles: one, fetch: failingPut }),
    (error: unknown) => error instanceof Error && error.message.includes('403') && !error.message.includes(passwordFor('care')),
  );
});

test('checkLogins：使用本機預設密碼完成種子後，所有展示帳號都通過', async () => {
  const fake = fakeSupabase();
  const localPasswordFor = passwordSource(url, {});
  await ensureAuthUsers({ url, secretKey, passwordFor: localPasswordFor, profiles: demoProfiles, fetch: fake.impl });
  const checks = await checkLogins({ url, publishableKey, passwordFor: localPasswordFor, profiles: demoProfiles, fetch: fake.impl });
  assert.deepEqual(checks.map(({ role, username, ok }) => [role, username, ok]),
    demoProfiles.map(({ role, username }) => [role, username, true]));
  const login = fake.calls.find(({ path }) => path.startsWith('/auth/v1/token'));
  assert.equal(login?.path, '/auth/v1/token?grant_type=password');
  assert.equal(login?.headers.get('apikey'), publishableKey);
});

test('checkLogins：token 的 sub 不等於 authUserId 的角色算失敗，其他不受影響', async () => {
  const fake = fakeSupabase({ tokenSub: (id) => (id === demoProfiles[3].authUserId ? randomUUID() : id) });
  await ensureAuthUsers({ url, secretKey, passwordFor, profiles: demoProfiles, fetch: fake.impl });
  const checks = await checkLogins({ url, publishableKey, passwordFor, profiles: demoProfiles, fetch: fake.impl });
  assert.deepEqual(checks.map(({ username, ok }) => [username, ok]),
    demoProfiles.map(({ username }) => [username, username !== 'coach']));
  assert.match(checks[3].reason ?? '', /sub/);
});

test('checkLogins：密碼不對、回應不是 token、連線失敗都算失敗，原因不含密碼', async () => {
  const fake = fakeSupabase();
  await ensureAuthUsers({ url, secretKey, passwordFor, profiles: one, fetch: fake.impl });
  const wrong = await checkLogins({ url, publishableKey, passwordFor: () => 'wrong-password', profiles: one, fetch: fake.impl });
  assert.equal(wrong[0].ok, false);
  assert.match(wrong[0].reason ?? '', /400/);

  const garbage = await checkLogins({
    url, publishableKey, passwordFor, profiles: one, fetch: async () => Response.json({ access_token: 'not-a-jwt' }),
  });
  assert.equal(garbage[0].ok, false);

  const broken = await checkLogins({
    url, publishableKey, passwordFor, profiles: one,
    fetch: async () => { throw new TypeError(`fetch failed ${passwordFor('care')}`); },
  });
  assert.equal(broken[0].ok, false);
  assert(!(broken[0].reason ?? '').includes(passwordFor('care')), broken[0].reason ?? '');
});

test('isLocalUrl：只有 127.0.0.1、localhost、::1 算本機', () => {
  for (const local of ['http://127.0.0.1:54321', 'http://localhost:54321', 'http://[::1]:54321', 'postgresql://postgres:postgres@127.0.0.1:54322/postgres']) {
    assert.equal(isLocalUrl(local), true, local);
  }
  for (const remote of ['https://abc.supabase.co', 'http://127.0.0.1.evil.example', 'http://localhost.evil.example',
    'http://192.168.0.5:54321', 'http://0.0.0.0:54321', 'not a url', '']) {
    assert.equal(isLocalUrl(remote), false, remote);
  }
});

test('isLocalDatabaseUrl：主機是本機且沒有任何查詢參數才算本機（pg 會用參數蓋掉主機與埠）', () => {
  assert.equal(isLocalDatabaseUrl('postgresql://postgres:postgres@127.0.0.1:54322/postgres'), true);
  assert.equal(isLocalDatabaseUrl('postgresql://u:p@localhost/db'), true);
  // 帶查詢參數一律確認不了：即使是無害的 sslmode，也不算本機
  assert.equal(isLocalDatabaseUrl('postgresql://u:p@localhost/db?sslmode=disable'), false);
  assert.equal(isLocalDatabaseUrl('postgresql://u:p@db.remote.example:5432/db'), false);
  assert.equal(isLocalDatabaseUrl('postgresql://u:p@127.0.0.1:5432/db?host=db.remote.example'), false);
  assert.equal(isLocalDatabaseUrl('postgresql://u:p@127.0.0.1:5432/db?hostaddr=10.0.0.5'), false);
  assert.equal(isLocalDatabaseUrl('postgresql://u:p@127.0.0.1:5432/db?port=5433'), false);
  assert.equal(isLocalDatabaseUrl('postgresql://u:p@127.0.0.1:5432/db?sslmode=disable&host=x'), false);
  assert.equal(isLocalDatabaseUrl('not a url'), false);
});

test('databaseTarget：主機、埠（預設 5432）、資料庫名稱；localhost 同 127.0.0.1；有查詢參數或解析不了回 null', () => {
  assert.deepEqual(databaseTarget('postgresql://u:p@localhost/my%20db'), { host: '127.0.0.1', port: '5432', database: 'my db' });
  assert.deepEqual(databaseTarget('postgresql://u:p@127.0.0.1:54322/postgres'), { host: '127.0.0.1', port: '54322', database: 'postgres' });
  for (const unsure of ['postgresql://u:p@127.0.0.1/db?port=5433', 'postgresql://u:p@127.0.0.1/db?host=x', 'not a url']) {
    assert.equal(databaseTarget(unsure), null, unsure);
  }
});

test('passwordSource：資料庫不是本機時和 SUPABASE_URL 不是本機一樣要求遠端保護', () => {
  const remoteDb = 'postgresql://u:p@db.remote.example:5432/db';
  assert.throws(() => passwordSource(url, {}, remoteDb), /SEED_ALLOW_REMOTE/);
  assert.throws(() => passwordSource(url, { SEED_ALLOW_REMOTE: '1' }, remoteDb), /SEED_PASSWORD/);
  assert.equal(passwordSource(url, { SEED_ALLOW_REMOTE: '1', SEED_PASSWORD: 'a-long-custom-password' }, remoteDb)('elder'),
    'a-long-custom-password');
  // 本機資料庫不受影響
  assert.equal(passwordSource(url, {}, 'postgresql://u:p@127.0.0.1:54322/db')('elder'), defaultPasswords.elder);
});

test('passwordSource：本機沒設 SEED_PASSWORD 用每個帳號各自的預設密碼', () => {
  const source = passwordSource(url, {});
  const usernames = new Set([...demoProfiles.map(({ username }) => username), 'care-b', 'coach-b', 'medical-b']);
  for (const username of usernames) assert.equal(source(username), defaultPasswords[username]);
  assert.equal(new Set([...usernames].map(source)).size, usernames.size);
  assert.throws(() => source('stranger'), /stranger/);
  // 空字串當作沒設
  assert.equal(passwordSource(url, { SEED_PASSWORD: '' })('elder'), defaultPasswords.elder);
});

test('passwordSource：本機設了 SEED_PASSWORD，所有展示帳號都用它', () => {
  const source = passwordSource(url, { SEED_PASSWORD: 'my-own-password' });
  for (const { username } of demoProfiles) assert.equal(source(username), 'my-own-password');
});

test('passwordSource 遠端保護：每一種組合', () => {
  const remote = 'https://abc.supabase.co';
  const strong = 'a-long-custom-password';
  // 沒有 SEED_ALLOW_REMOTE
  assert.throws(() => passwordSource(remote, { SEED_PASSWORD: strong }), /SEED_ALLOW_REMOTE/);
  assert.throws(() => passwordSource(remote, {}), /SEED_ALLOW_REMOTE/);
  assert.throws(() => passwordSource(remote, { SEED_ALLOW_REMOTE: '0', SEED_PASSWORD: strong }), /SEED_ALLOW_REMOTE/);
  assert.throws(() => passwordSource(remote, { SEED_ALLOW_REMOTE: 'true', SEED_PASSWORD: strong }), /SEED_ALLOW_REMOTE/);
  // 有 SEED_ALLOW_REMOTE 但沒有自訂密碼
  assert.throws(() => passwordSource(remote, { SEED_ALLOW_REMOTE: '1' }), /SEED_PASSWORD/);
  assert.throws(() => passwordSource(remote, { SEED_ALLOW_REMOTE: '1', SEED_PASSWORD: '' }), /SEED_PASSWORD/);
  // 太短（11 個字元）與剛好 12 個字元
  assert.throws(() => passwordSource(remote, { SEED_ALLOW_REMOTE: '1', SEED_PASSWORD: 'x'.repeat(11) }), /12/);
  assert.equal(passwordSource(remote, { SEED_ALLOW_REMOTE: '1', SEED_PASSWORD: 'x'.repeat(12) })('elder'), 'x'.repeat(12));
  // 等於任何一組預設密碼
  for (const password of Object.values(defaultPasswords)) {
    assert.throws(() => passwordSource(remote, { SEED_ALLOW_REMOTE: '1', SEED_PASSWORD: password }), /預設/, password);
  }
  // 全部合格：所有展示帳號都用自訂密碼
  const source = passwordSource(remote, { SEED_ALLOW_REMOTE: '1', SEED_PASSWORD: strong });
  for (const { username } of demoProfiles) assert.equal(source(username), strong);
});

test('passwordSource 遠端保護的錯誤訊息不含 SEED_PASSWORD 的值', () => {
  const password = Object.values(defaultPasswords)[0];
  assert.throws(
    () => passwordSource('https://abc.supabase.co', { SEED_ALLOW_REMOTE: '1', SEED_PASSWORD: password }),
    (error: unknown) => error instanceof Error && !error.message.includes(password),
  );
  assert.throws(
    () => passwordSource('https://abc.supabase.co', { SEED_PASSWORD: 'short-secret' }),
    (error: unknown) => error instanceof Error && !error.message.includes('short-secret'),
  );
});

test('真的 Supabase：建立、重跑、改密碼後改回來、登入通過（需要 TEST_SUPABASE_*）', onlySupabase, async (t) => {
  const base = process.env.TEST_SUPABASE_URL as string;
  const realSecret = process.env.TEST_SUPABASE_SECRET_KEY as string;
  const realPublishable = process.env.TEST_SUPABASE_PUBLISHABLE_KEY as string;
  const admin = { 'Content-Type': 'application/json', apikey: realSecret, Authorization: 'Bearer ' + realSecret };

  // 隨機 uuid 與隨機 username 的假帳號，不動到開發者本機的示範帳號
  const profiles = (['elder', 'care'] as const).map((role) => ({
    authUserId: randomUUID(), username: `seedtest-${randomUUID().slice(0, 8)}`, role,
  }));
  t.after(async () => {
    for (const { authUserId } of profiles) {
      await fetch(`${base}/auth/v1/admin/users/${authUserId}`, { method: 'DELETE', headers: admin });
    }
  });
  const password = randomUUID();
  const options = { url: base, secretKey: realSecret, profiles, passwordFor: () => password };

  assert.deepEqual((await ensureAuthUsers(options)).map(({ outcome }) => outcome), ['created', 'created']);
  assert.deepEqual((await ensureAuthUsers(options)).map(({ outcome }) => outcome), ['updated', 'updated']);
  const check = () => checkLogins({ url: base, publishableKey: realPublishable, passwordFor: () => password, profiles });
  assert(!(await check()).some(({ ok }) => !ok), '建好後全部登入通過');

  // 改掉其中一個的密碼：登入失敗；再 ensure 一次就改回來
  const changed = await fetch(`${base}/auth/v1/admin/users/${profiles[0].authUserId}`, {
    method: 'PUT', headers: admin, body: JSON.stringify({ password: randomUUID() }),
  });
  assert.equal(changed.status, 200);
  assert.equal((await check())[0].ok, false);
  await ensureAuthUsers(options);
  assert(!(await check()).some(({ ok }) => !ok), '密碼改回來之後全部登入通過');
});
