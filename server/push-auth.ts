import type { Db } from './db/db.js';

export async function readPushUsers(db: Pick<Db, 'query'>, ids: string[]): Promise<Map<string, string>> {
  // 登出只結束 session。以建立時間識別同 UUID 重建的帳號，轉成文字避免 Date 截掉微秒。
  // 空名單也執行查詢，缺表或權限不足時不能當作帳號不存在。
  const users = await db.query<{ id: string; created_us: string }>(
    `select id, (extract(epoch from created_at) * 1000000)::bigint::text as created_us
     from auth.users
     where id = any($1::uuid[]) and created_at is not null and deleted_at is null
       and (banned_until is null or banned_until <= now())`,
    [ids],
  );
  return new Map(users.map(({ id, created_us }) => [id, created_us]));
}
