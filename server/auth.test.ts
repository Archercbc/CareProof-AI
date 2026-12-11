import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  CompactSign, createLocalJWKSet, errors, exportJWK, generateKeyPair, generateSecret, SignJWT, UnsecuredJWT,
  type JWTVerifyGetKey,
} from 'jose';
import { createSupabaseAuthenticator } from './auth.js';
import { openPg } from './db/db.js';
import { readPushUsers } from './push-auth.js';

const url = 'http://127.0.0.1:54321';
const userId = '00000000-0000-4000-8000-000000000003';
const kid = 'test-key';

const onlySupabase = {
  skip: process.env.TEST_SUPABASE_URL && process.env.TEST_SUPABASE_SECRET_KEY && process.env.TEST_SUPABASE_PUBLISHABLE_KEY
    ? false
    : '沒有 TEST_SUPABASE_URL、TEST_SUPABASE_SECRET_KEY、TEST_SUPABASE_PUBLISHABLE_KEY，需要真的 Supabase',
};

async function keyring() {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const jwks = createLocalJWKSet({ keys: [{ ...await exportJWK(publicKey), kid, alg: 'ES256', use: 'sig' }] });
  return { jwks, privateKey };
}

type Claims = { iss?: string; aud?: string; sub?: string | null; exp?: number | string | null };
type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

/** 預設是合格的 token；claims 只改指定的欄位，header 覆蓋標頭（值給 undefined 就是不帶）。 */
async function sign(key: PrivateKey, claims: Claims = {}, header: { kid?: string | undefined } = {}) {
  const jwt = new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid, ...header })
    .setIssuer(claims.iss ?? url + '/auth/v1')
    .setAudience(claims.aud ?? 'authenticated')
    .setIssuedAt();
  if (claims.exp !== null) jwt.setExpirationTime(claims.exp ?? '1h');
  if (claims.sub !== null) jwt.setSubject(claims.sub ?? userId);
  return jwt.sign(key);
}

const publishableKey = 'sb_publishable_test';

type Call = { url: string; apikey: string | null; authorization: string | null };

/** 假的 Supabase /auth/v1/user：記下每次呼叫，回指定的狀態與內文。 */
function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const inits: (RequestInit | undefined)[] = [];
  const impl: typeof fetch = async (input, init) => {
    inits.push(init);
    const headers = new Headers(init?.headers);
    calls.push({ url: String(input), apikey: headers.get('apikey'), authorization: headers.get('authorization') });
    return respond();
  };
  return { calls, inits, impl };
}

const userOk = (id = userId) => () => Response.json({ id });

/** 遠端確認一律通過：只測本地驗簽的案例用。 */
function localAuth(jwks: JWTVerifyGetKey) {
  return createSupabaseAuthenticator({ url, publishableKey, jwks, fetch: fakeFetch(userOk()).impl });
}

test('簽章、期限、發行者、受眾、sub 都對的 token 回傳使用者 id', async () => {
  const { jwks, privateKey } = await keyring();
  const auth = localAuth(jwks);
  assert.deepEqual(await auth.verify(await sign(privateKey)), { userId });
});

test('用另一把金鑰簽的 token 回 null', async () => {
  const { jwks } = await keyring();
  const other = await generateKeyPair('ES256');
  const auth = localAuth(jwks);
  assert.equal(await auth.verify(await sign(other.privateKey)), null);
});

test('過期的 token 回 null', async () => {
  const { jwks, privateKey } = await keyring();
  const auth = localAuth(jwks);
  const past = Math.floor(Date.now() / 1000) - 3600;
  assert.equal(await auth.verify(await sign(privateKey, { exp: past })), null);
});

test('iss 不是這個 Supabase 的 token 回 null', async () => {
  const { jwks, privateKey } = await keyring();
  const auth = localAuth(jwks);
  assert.equal(await auth.verify(await sign(privateKey, { iss: 'https://evil.example/auth/v1' })), null);
});

test('aud 不是 authenticated 的 token 回 null', async () => {
  const { jwks, privateKey } = await keyring();
  const auth = localAuth(jwks);
  assert.equal(await auth.verify(await sign(privateKey, { aud: 'anon' })), null);
});

test('沒有 sub 的 token 回 null', async () => {
  const { jwks, privateKey } = await keyring();
  const auth = localAuth(jwks);
  assert.equal(await auth.verify(await sign(privateKey, { sub: null })), null);
});

test('sub 是空字串的 token 回 null', async () => {
  const { jwks, privateKey } = await keyring();
  const auth = localAuth(jwks);
  assert.equal(await auth.verify(await sign(privateKey, { sub: '' })), null);
});

test('沒有 exp 的 token 回 null：永不過期的 token 不收', async () => {
  const { jwks, privateKey } = await keyring();
  const auth = localAuth(jwks);
  assert.equal(await auth.verify(await sign(privateKey, { exp: null })), null);
});

test('標頭 kid 不在 JWKS 裡的 token 回 null，不丟錯', async () => {
  const { jwks, privateKey } = await keyring();
  const auth = localAuth(jwks);
  assert.equal(await auth.verify(await sign(privateKey, {}, { kid: 'rotated-away' })), null);
});

test('JWKS 有兩把都符合的金鑰、token 沒有 kid 時回 null，不丟錯', async () => {
  const first = await generateKeyPair('ES256');
  const second = await generateKeyPair('ES256');
  const jwks = createLocalJWKSet({
    keys: [await exportJWK(first.publicKey), await exportJWK(second.publicKey)],
  });
  const auth = localAuth(jwks);
  assert.equal(await auth.verify(await sign(first.privateKey, {}, { kid: undefined })), null);
});

test('簽章正確但 payload 不是 JSON 的 token 回 null，不丟錯', async () => {
  const { jwks, privateKey } = await keyring();
  const auth = localAuth(jwks);
  const token = await new CompactSign(new TextEncoder().encode('not json'))
    .setProtectedHeader({ typ: 'JWT', alg: 'ES256', kid })
    .sign(privateKey);
  assert.equal(await auth.verify(token), null);
});

test('帶不認得的 crit 標頭的 token 回 null，不丟錯', async () => {
  const { jwks, privateKey } = await keyring();
  const auth = localAuth(jwks);
  const payload = JSON.stringify({
    iss: url + '/auth/v1', aud: 'authenticated', sub: userId, exp: Math.floor(Date.now() / 1000) + 3600,
  });
  // 簽發端宣告認得 x-ext；驗證端沒有，必須拒絕
  const token = await new CompactSign(new TextEncoder().encode(payload))
    .setProtectedHeader({ typ: 'JWT', alg: 'ES256', kid, crit: ['x-ext'], 'x-ext': true })
    .sign(privateKey, { crit: { 'x-ext': true } });
  assert.equal(await auth.verify(token), null);
});

test('演算法被換掉的 token 回 null：HS256 與 alg none', async () => {
  const secret = await generateSecret('HS256');
  // 不管 token 標頭寫什麼 alg 都交出這把對稱金鑰：只有演算法白名單擋得住
  const anyAlg: JWTVerifyGetKey = async () => secret;
  const auth = localAuth(anyAlg);
  const hs256 = await new SignJWT({})
    .setProtectedHeader({ alg: 'HS256', kid })
    .setIssuer(url + '/auth/v1').setAudience('authenticated').setSubject(userId).setExpirationTime('1h')
    .sign(secret);
  assert.equal(await auth.verify(hs256), null);
  const none = new UnsecuredJWT({})
    .setIssuer(url + '/auth/v1').setAudience('authenticated').setSubject(userId).setExpirationTime('1h')
    .encode();
  assert.equal(await auth.verify(none), null);
});

test('垃圾字串回 null，不丟錯', async () => {
  const { jwks } = await keyring();
  const auth = localAuth(jwks);
  for (const token of ['', 'abc', 'a.b.c']) {
    assert.equal(await auth.verify(token), null, JSON.stringify(token));
  }
});

test('取不到 JWKS 時往外丟錯，不回 null 也不放行', async () => {
  const { privateKey } = await keyring();
  const token = await sign(privateKey);
  const unreachable: JWTVerifyGetKey = async () => { throw new Error('connect ECONNREFUSED'); };
  await assert.rejects(localAuth(unreachable).verify(token), /ECONNREFUSED/);
  const timeout: JWTVerifyGetKey = async () => { throw new errors.JWKSTimeout(); };
  await assert.rejects(localAuth(timeout).verify(token), errors.JWKSTimeout);
  const badStatus: JWTVerifyGetKey = async () => { throw new errors.JOSEError('Expected 200 OK from the JSON Web Key Set HTTP response'); };
  await assert.rejects(localAuth(badStatus).verify(token), /200 OK/);
});

test('Supabase 回 200 且 id 相符：通過，並帶 apikey 與 Authorization 標頭打 /auth/v1/user',async () => {
  const { jwks, privateKey } = await keyring();
  const remote = fakeFetch(userOk());
  const auth = createSupabaseAuthenticator({ url, publishableKey, jwks, fetch: remote.impl });
  const token = await sign(privateKey);
  assert.deepEqual(await auth.verify(token), { userId });
  assert.deepEqual(remote.calls, [{
    url: url + '/auth/v1/user', apikey: publishableKey, authorization: 'Bearer ' + token,
  }]);
});

test('Supabase 回 403（登出、停權、刪帳號）或 401：回 null',async (t) => {
  t.mock.method(console, 'error', () => {});
  const { jwks, privateKey } = await keyring();
  const token = await sign(privateKey);
  for (const status of [403, 401]) {
    const remote = fakeFetch(() => Response.json({ error_code: 'session_not_found' }, { status }));
    const auth = createSupabaseAuthenticator({ url, publishableKey, jwks, fetch: remote.impl });
    assert.equal(await auth.verify(token), null, String(status));
  }
});

test('Supabase 回 200 但 id 不符、或內文不是預期形狀：回 null',async () => {
  const { jwks, privateKey } = await keyring();
  const token = await sign(privateKey);
  const responses = [
    () => Response.json({ id: '00000000-0000-4000-8000-0000000000ff' }),
    () => Response.json({}),
    () => Response.json(null),
    () => new Response('not json'),
  ];
  for (const respond of responses) {
    const auth = createSupabaseAuthenticator({ url, publishableKey, jwks, fetch: fakeFetch(respond).impl });
    assert.equal(await auth.verify(token), null);
  }
});

test('Supabase 回 500 或 429：丟錯，不放行也不回 null',async () => {
  const { jwks, privateKey } = await keyring();
  const token = await sign(privateKey);
  for (const status of [500, 429]) {
    const remote = fakeFetch(() => new Response('', { status }));
    const auth = createSupabaseAuthenticator({ url, publishableKey, jwks, fetch: remote.impl });
    await assert.rejects(auth.verify(token), new RegExp(String(status)));
  }
});

test('向 Supabase 確認時 fetch 丟錯：丟錯，不放行',async () => {
  const { jwks, privateKey } = await keyring();
  const remote = fakeFetch(() => { throw new TypeError('fetch failed'); });
  const auth = createSupabaseAuthenticator({ url, publishableKey, jwks, fetch: remote.impl });
  await assert.rejects(auth.verify(await sign(privateKey)), /fetch failed/);
});

test('Supabase 回 401 時記一行 log（固定前綴、狀態碼、error_code），不含 token 與金鑰；403 不記', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const { jwks, privateKey } = await keyring();
  const token = await sign(privateKey);
  const verifyWith = (status: number) => createSupabaseAuthenticator({
    url, publishableKey, jwks,
    fetch: fakeFetch(() => Response.json({ error_code: 'bad_jwt' }, { status })).impl,
  }).verify(token);

  assert.equal(await verifyWith(403), null);
  assert.equal(logged.mock.callCount(), 0);

  assert.equal(await verifyWith(401), null);
  assert.equal(logged.mock.callCount(), 1);
  const text = logged.mock.calls[0].arguments.map(String).join(' ');
  assert(text.includes('[auth]') && text.includes('401') && text.includes('bad_jwt'), text);
  assert(!text.includes(token) && !text.includes(publishableKey), text);
});

test('Supabase 回 500 或 429 時丟的錯帶字串型的 code，讓 app 的 503 log 分得出來', async () => {
  const { jwks, privateKey } = await keyring();
  const token = await sign(privateKey);
  for (const status of [500, 429]) {
    const auth = createSupabaseAuthenticator({
      url, publishableKey, jwks, fetch: fakeFetch(() => new Response('', { status })).impl,
    });
    await assert.rejects(auth.verify(token), (error: unknown) =>
      error instanceof Error && 'code' in error && error.code === 'SUPABASE_AUTH_' + status);
  }
});

test('向 Supabase 確認逾時：丟錯，不回 null 也不放行', { timeout: 2000 }, async () => {
  const { jwks, privateKey } = await keyring();
  // 一直等到 signal 中止才 reject：沒有帶 signal 就永遠不會結束
  // AbortSignal.timeout 的計時器是 unref 的，Node 22 上假 fetch 若沒有東西撐住事件迴圈，會在計時器觸發前就判定迴圈空了；
  // 真的 fetch 有 socket 撐著，所以這裡用 setInterval 代替，abort 時再清掉
  const hanging: typeof fetch = (_input, init) => new Promise<Response>((_resolve, reject) => {
    const keepAlive = setInterval(() => {}, 1000);
    init?.signal?.addEventListener('abort', () => {
      clearInterval(keepAlive);
      reject(init?.signal?.reason);
    });
  });
  const auth = createSupabaseAuthenticator({ url, publishableKey, jwks, fetch: hanging, confirmTimeoutMs: 20 });
  await assert.rejects(auth.verify(await sign(privateKey)));
});

test('Supabase 回 200 但讀內文時連線中斷：丟錯，不回 null', async () => {
  const { jwks, privateKey } = await keyring();
  const broken = () => new Response(
    new ReadableStream({ start: (controller) => controller.error(new TypeError('terminated')) }),
    { status: 200 },
  );
  const auth = createSupabaseAuthenticator({ url, publishableKey, jwks, fetch: fakeFetch(broken).impl });
  await assert.rejects(auth.verify(await sign(privateKey)), /terminated/);
});

test('向 Supabase 確認時不跟隨轉址：redirect 是 error', async () => {
  const { jwks, privateKey } = await keyring();
  const remote = fakeFetch(userOk());
  const auth = createSupabaseAuthenticator({ url, publishableKey, jwks, fetch: remote.impl });
  await auth.verify(await sign(privateKey));
  assert.equal(remote.inits.length, 1);
  assert.equal(remote.inits[0]?.redirect, 'error');
});

test('本地驗簽不合格的 token 不會打 Supabase', async () => {
  const { jwks, privateKey } = await keyring();
  const other = await generateKeyPair('ES256');
  const remote = fakeFetch(userOk());
  const auth = createSupabaseAuthenticator({ url, publishableKey, jwks, fetch: remote.impl });
  const past = Math.floor(Date.now() / 1000) - 3600;
  const tokens = ['', 'abc', await sign(other.privateKey), await sign(privateKey, { exp: past })];
  for (const token of tokens) assert.equal(await auth.verify(token), null);
  assert.equal(remote.calls.length, 0);
});

test('同一個 token 連驗兩次，每次都向 Supabase 確認，不快取', async () => {
  const { jwks, privateKey } = await keyring();
  const remote = fakeFetch(userOk());
  const auth = createSupabaseAuthenticator({ url, publishableKey, jwks, fetch: remote.impl });
  const token = await sign(privateKey);
  assert.deepEqual(await auth.verify(token), { userId });
  assert.deepEqual(await auth.verify(token), { userId });
  assert.equal(remote.calls.length, 2);
});

test('真的 Supabase：通過；登出、停權、刪帳號後同一個 token 立刻驗不過（需要 TEST_SUPABASE_*）', onlySupabase, async (t) => {
  const base = process.env.TEST_SUPABASE_URL as string;
  const secretKey = process.env.TEST_SUPABASE_SECRET_KEY as string;
  const realPublishableKey = process.env.TEST_SUPABASE_PUBLISHABLE_KEY as string;
  const admin = { 'Content-Type': 'application/json', apikey: secretKey, Authorization: 'Bearer ' + secretKey };
  const auth = createSupabaseAuthenticator({ url: base, publishableKey: realPublishableKey });
  // openTestDb 建的是隔離資料庫，只有 Supabase 主庫看得到真的 auth.users。
  const authDb = process.env.TEST_DATABASE_URL ? openPg(process.env.TEST_DATABASE_URL) : undefined;
  if (authDb) t.after(() => authDb.close());

  // 建一個隨機帳號並登入；先登記清理再檢查結果：只刪這次自己建的那個 id（已被刪掉的再刪也無妨）
  async function signUp() {
    const id = randomUUID();
    const email = `auth-test-${randomUUID()}@careproof.test`;
    const password = randomUUID();
    const created = await fetch(base + '/auth/v1/admin/users', {
      method: 'POST', headers: admin, body: JSON.stringify({ id, email, password, email_confirm: true }),
    });
    t.after(async () => {
      await fetch(`${base}/auth/v1/admin/users/${id}`, { method: 'DELETE', headers: admin });
    });
    assert.equal(created.status, 200);
    if (authDb) assert.ok((await readPushUsers(authDb, [id])).has(id));
    const login = await fetch(base + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: realPublishableKey },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(login.status, 200);
    const { access_token: token } = await login.json() as { access_token: string };
    return { id, token };
  }

  const { id, token } = await signUp();
  assert.deepEqual(await auth.verify(token), { userId: id });
  // 最後一個字元的低 4 位元是填補位，只動它解碼後可能完全相同；翻轉最高位元才一定改到簽章
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const flipped = alphabet[(alphabet.indexOf(token.slice(-1)) + 32) % 64];
  assert.equal(await auth.verify(token.slice(0, -1) + flipped), null);

  // 登出：只結束這個 session
  const logout = await fetch(base + '/auth/v1/logout?scope=local', {
    method: 'POST', headers: { apikey: realPublishableKey, Authorization: 'Bearer ' + token },
  });
  assert.equal(logout.status, 204);
  assert.equal(await auth.verify(token), null);

  // 停權
  const banned = await signUp();
  assert.deepEqual(await auth.verify(banned.token), { userId: banned.id });
  const ban = await fetch(`${base}/auth/v1/admin/users/${banned.id}`, {
    method: 'PUT', headers: admin, body: JSON.stringify({ ban_duration: '24h' }),
  });
  assert.equal(ban.status, 200);
  assert.equal(await auth.verify(banned.token), null);

  // 刪帳號
  const removed = await signUp();
  assert.deepEqual(await auth.verify(removed.token), { userId: removed.id });
  const deleted = await fetch(`${base}/auth/v1/admin/users/${removed.id}`, { method: 'DELETE', headers: admin });
  assert.equal(deleted.status, 200);
  assert.equal(await auth.verify(removed.token), null);

  if (authDb) {
    const eligible = await readPushUsers(authDb, [id, banned.id, removed.id]);
    assert.deepEqual([...eligible.keys()], [id], '登出保留推播資格，停權或刪帳後不再推播');
  }
});
