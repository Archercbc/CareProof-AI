import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';

export type Authenticator = {
  /** 驗不過一律回 null（不丟錯、不分原因）；只有「驗證服務連不上」這種無法判斷的情況才丟錯，呼叫端要當成 503，不能放行。 */
  verify(token: string): Promise<{ userId: string } | null>;
};

// token 本身不合格的 jose 錯誤碼；其他錯誤（逾時、JWKS 端點回錯、網路錯誤）無法判斷 token 好壞，往外丟
const rejectedTokenCodes = new Set<string>([
  'ERR_JOSE_ALG_NOT_ALLOWED',
  'ERR_JOSE_NOT_SUPPORTED',
  'ERR_JWKS_MULTIPLE_MATCHING_KEYS',
  'ERR_JWKS_NO_MATCHING_KEY',
  'ERR_JWS_INVALID',
  'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
  'ERR_JWT_CLAIM_VALIDATION_FAILED',
  'ERR_JWT_EXPIRED',
  'ERR_JWT_INVALID',
]);

/** 向 Supabase 確認登入狀態時無法判斷的結果；code 讓 app 的 503 log 分得出是哪一種狀態碼。 */
class SupabaseAuthError extends Error {
  readonly code: string;

  constructor(status: number) {
    super(`Supabase 確認登入狀態回傳 ${status}`);
    this.name = 'SupabaseAuthError';
    this.code = `SUPABASE_AUTH_${status}`;
  }
}

export function createSupabaseAuthenticator({
  url, publishableKey, jwks, fetch: fetchImpl = fetch, confirmTimeoutMs = 5000,
}: {
  /** SUPABASE_URL，結尾不帶斜線；issuer = url + '/auth/v1' */
  url: string;
  /** 向 Supabase 確認 session 還在時放在 apikey 標頭 */
  publishableKey: string;
  /** 測試注入用；沒給就用 Supabase 的遠端 JWKS */
  jwks?: JWTVerifyGetKey;
  /** 測試注入用；沒給就用全域 fetch */
  fetch?: typeof fetch;
  /** 向 Supabase 確認登入狀態的逾時毫秒數；測試用短的 */
  confirmTimeoutMs?: number;
}): Authenticator {
  const issuer = url + '/auth/v1';
  const keys = jwks ?? createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'));

  async function verifySignature(token: string) {
    try {
      // exp 必填：沒有 exp 的 token 永遠不會過期
      const { payload } = await jwtVerify(token, keys, {
        issuer, audience: 'authenticated', algorithms: ['ES256'], requiredClaims: ['exp', 'sub'],
      });
      return typeof payload.sub === 'string' && payload.sub !== '' ? payload.sub : null;
    } catch (error) {
      if (error instanceof errors.JOSEError && rejectedTokenCodes.has(error.code)) return null;
      throw error;
    }
  }

  // 簽章對只代表 token 沒被偽造；登出、停權、刪帳號後它仍然「有效」，所以每次都問 Supabase。
  // 只有 200 放行；401、403 是確定失效；其他結果無法判斷，往外丟，不能放行。
  async function confirmSession(token: string, userId: string) {
    const response = await fetchImpl(issuer + '/user', {
      headers: { apikey: publishableKey, Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(confirmTimeoutMs),
      redirect: 'error',
    });
    if (response.status === 200) {
      // 讀內文失敗（連線中斷、逾時）無法判斷，往外丟；只有內文不是合法 JSON 或形狀不對才算不通過
      const text = await response.text();
      let body: unknown = null;
      try { body = JSON.parse(text); } catch { /* 不是 JSON：下面的形狀檢查會擋掉 */ }
      return typeof body === 'object' && body !== null && 'id' in body && body.id === userId;
    }
    if (response.status === 401) {
      // 401 比較可能是後端的 apikey 設定錯，不是使用者的 session 失效：記下來讓人查（不記 token 與金鑰）
      const body: unknown = await response.json().catch(() => null);
      const code = typeof body === 'object' && body !== null && 'error_code' in body && typeof body.error_code === 'string'
        ? ` ${body.error_code}` : '';
      console.error('[auth] Supabase 回 401，請檢查後端的 SUPABASE_PUBLISHABLE_KEY：' + response.status + code);
      return false;
    }
    await response.body?.cancel();
    if (response.status === 403) return false;
    throw new SupabaseAuthError(response.status);
  }

  return {
    async verify(token) {
      const userId = await verifySignature(token);
      if (userId === null) return null;
      return await confirmSession(token, userId) ? { userId } : null;
    },
  };
}
