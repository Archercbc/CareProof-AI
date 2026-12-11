import type { Profile } from '../db/profile-store.js';

/** 本機 Supabase 的預設展示密碼，每個帳號各一組；沿用原型登入頁已經公開的展示密碼。 */
export const defaultPasswords: Readonly<Record<string, string>> = {
  elder: 'Elder@CareProof26',
  family: 'Family@CareProof26',
  care: 'Care@CareProof26',
  coach: 'Coach@CareProof26',
  medical: 'Medical@CareProof26',
  'care-b': 'CareB@CareProof26',
  'coach-b': 'CoachB@CareProof26',
  'medical-b': 'MedicalB@CareProof26',
};

export const minRemotePasswordLength = 12;

/** 只有 127.0.0.1、localhost、::1 算本機；網址解析不了也不算。 */
export function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[(.*)\]$/, '$1');
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

export type DatabaseTarget = { host: string; port: string; database: string };

/**
 * 資料庫連線字串實際會連到的目標（localhost 與 127.0.0.1 視為相同）。
 * pg 會用 host、hostaddr、port 等查詢參數蓋掉網址本身的值，而且 pg-connection-string 只是 pg 的間接相依、
 * 不能直接 import，所以帶任何查詢參數都「無法確認」，回 null；解析不了也回 null。
 * 本機判斷與「是不是同一個資料庫」的判斷都只經過這一個守衛。
 */
export function databaseTarget(url: string): DatabaseTarget | null {
  try {
    const parsed = new URL(url);
    if (parsed.search !== '') return null;
    const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
    return {
      host: host === 'localhost' ? '127.0.0.1' : host,
      port: parsed.port || '5432',
      database: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
    };
  } catch {
    return null;
  }
}

/** 資料庫連線字串是否在本機：主機是本機，而且目標確認得了（沒有任何查詢參數）。 */
export function isLocalDatabaseUrl(url: string): boolean {
  return isLocalUrl(url) && databaseTarget(url) !== null;
}

export type PasswordFor = (username: string) => string;
// process.env 可以直接傳入
export type SeedEnv = Readonly<Record<string, string | undefined>>;

/**
 * 決定每個示範帳號用的密碼。本機：SEED_PASSWORD 有設就全部用它，否則用各帳號的預設密碼。
 * 不是本機（SUPABASE_URL 或資料庫連線字串其中一個不是本機）：必須 SEED_ALLOW_REMOTE=1 且有自訂的
 * SEED_PASSWORD（至少 12 字元、不等於任何預設密碼），否則丟錯。錯誤訊息不含密碼。
 */
export function passwordSource(url: string, env: SeedEnv, databaseUrl?: string): PasswordFor {
  const custom = env.SEED_PASSWORD || undefined;
  if (!isLocalUrl(url) || (databaseUrl && !isLocalDatabaseUrl(databaseUrl))) {
    if (env.SEED_ALLOW_REMOTE !== '1') {
      throw new Error('SUPABASE_URL 或 DATABASE_URL 不是本機：要對遠端建立示範帳號，必須設定 SEED_ALLOW_REMOTE=1。');
    }
    if (!custom) throw new Error('對遠端建立示範帳號必須設定自訂的 SEED_PASSWORD，不能用預設密碼。');
    if (custom.length < minRemotePasswordLength) {
      throw new Error(`SEED_PASSWORD 太短：對遠端至少要 ${minRemotePasswordLength} 個字元。`);
    }
    if (Object.values(defaultPasswords).includes(custom)) {
      throw new Error('SEED_PASSWORD 不能等於預設的展示密碼。');
    }
  }
  if (custom) return () => custom;
  return (username) => {
    const password = Object.hasOwn(defaultPasswords, username) ? defaultPasswords[username] : undefined;
    if (!password) throw new Error(`帳號 ${username} 沒有預設密碼，請設定 SEED_PASSWORD。`);
    return password;
  };
}

type AuthProfile = Pick<Profile, 'authUserId' | 'username' | 'role'>;

export type EnsureResult = { username: string; outcome: 'created' | 'updated' };

export type EnsureOptions = {
  url: string;
  secretKey: string;
  passwordFor: PasswordFor;
  profiles: readonly AuthProfile[];
  fetch?: typeof fetch;
};

export const emailOf = (username: string) => `${username}@careproof.test`;

const trimUrl = (url: string) => url.replace(/\/+$/, '');

/** 用 admin API 建立或更新每個示範帳號（id 固定為 authUserId）；重跑只會是 updated。 */
export async function ensureAuthUsers(
  { url, secretKey, passwordFor, profiles, fetch: send = fetch }: EnsureOptions,
): Promise<EnsureResult[]> {
  const base = `${trimUrl(url)}/auth/v1/admin/users`;
  const headers = { 'Content-Type': 'application/json', apikey: secretKey, Authorization: 'Bearer ' + secretKey };
  const call = (target: string, method: string, body?: unknown) => send(target, {
    method, headers, redirect: 'error', body: body === undefined ? undefined : JSON.stringify(body),
  });
  const fail = (username: string, step: string, status: number) =>
    new Error(`示範帳號 ${username}：${step}失敗（HTTP ${status}）`);

  const results: EnsureResult[] = [];
  for (const { authUserId, username } of profiles) {
    const found = await call(`${base}/${authUserId}`, 'GET');
    if (found.status !== 200 && found.status !== 404) throw fail(username, '查詢', found.status);
    const fields = { email: emailOf(username), password: passwordFor(username), email_confirm: true };
    if (found.status === 200) {
      const updated = await call(`${base}/${authUserId}`, 'PUT', { ...fields, ban_duration: 'none' });
      if (updated.status !== 200) throw fail(username, '更新', updated.status);
      results.push({ username, outcome: 'updated' });
    } else {
      // email 被另一個 id 佔用時這裡會是 4xx：照實丟錯，不刪別人的帳號
      const created = await call(base, 'POST', { id: authUserId, ...fields });
      if (created.status !== 200 && created.status !== 201) throw fail(username, '建立', created.status);
      results.push({ username, outcome: 'created' });
    }
  }
  return results;
}

export type LoginCheck = { role: string; username: string; ok: boolean; reason: string | null };

export type CheckOptions = {
  url: string;
  publishableKey: string;
  passwordFor: PasswordFor;
  profiles: readonly AuthProfile[];
  fetch?: typeof fetch;
};

function member(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

/** 只解碼、不驗簽（驗簽是後端的事）；讀不出 sub 回 null。 */
function subjectOf(token: unknown): string | null {
  if (typeof token !== 'string') return null;
  try {
    const sub = member(JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')), 'sub');
    return typeof sub === 'string' ? sub : null;
  } catch {
    return null;
  }
}

/** 對每個帳號用密碼登入，確認拿到的 token 的 sub 就是該帳號的 authUserId。 */
export async function checkLogins(
  { url, publishableKey, passwordFor, profiles, fetch: send = fetch }: CheckOptions,
): Promise<LoginCheck[]> {
  const results: LoginCheck[] = [];
  for (const { authUserId, username, role } of profiles) {
    const outcome = async (): Promise<string | null> => {
      const response = await send(`${trimUrl(url)}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: publishableKey },
        redirect: 'error',
        body: JSON.stringify({ email: emailOf(username), password: passwordFor(username) }),
      });
      if (response.status !== 200) return `登入失敗（HTTP ${response.status}）`;
      const sub = subjectOf(member(await response.json(), 'access_token'));
      if (sub === null) return '登入回應裡沒有可讀的 access token';
      return sub === authUserId ? null : 'token 的 sub 與 profiles 的 authUserId 不同';
    };
    let reason: string | null;
    try {
      reason = await outcome();
    } catch (error) {
      reason = '登入請求失敗：' + (error instanceof Error ? error.name : '未知錯誤');
    }
    results.push({ role, username, ok: reason === null, reason });
  }
  return results;
}
