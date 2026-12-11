import type { AccessScope, DirectoryAccount } from '../../shared/access.js';
import type { Role } from '../../shared/demo.js';
import type { Db } from './db.js';

/** scopes：個案本人是空陣列。 */
export type Profile = DirectoryAccount & { authUserId: string };

type Row = Record<string, unknown>;

const uuidFormat = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toProfile(row: Row): Profile {
  return {
    id: row.id as string,
    authUserId: row.auth_user_id as string,
    username: row.username as string,
    name: row.name as string,
    role: row.role as Role,
    organization: row.organization as string | null,
    scopes: row.scopes as AccessScope[],
  };
}

/** 略過已存在的帳號，保留 Auth 或帳號名稱屬於另一個帳號時的唯一鍵錯誤。回傳新寫入筆數。 */
export async function seedProfiles(db: Db, profiles: readonly Profile[]): Promise<number> {
  const insert = `insert into profiles (id, auth_user_id, username, name, role, organization, scopes)
    values ($1::text, $2::uuid, $3::text, $4::text, $5::text, $6::text, $7::text[])`;
  let written = 0;
  for (const profile of profiles) {
    const values = [profile.id, profile.authUserId, profile.username, profile.name, profile.role,
      profile.organization, profile.scopes];
    // 併行寫入同一帳號時，PostgreSQL 可能先遇到 Auth 或帳號名稱的唯一鍵。
    const [inserted] = await db.query(`${insert} on conflict do nothing returning id`, values);
    if (inserted) {
      written++;
      continue;
    }
    // 另起查詢來讀取併行寫入已提交的帳號。不存在時保留原本的唯一鍵檢查。
    const [existing] = await db.query('select id from profiles where id = $1', [profile.id]);
    if (!existing) {
      const result = await db.query(`${insert} on conflict (id) do nothing returning id`, values);
      written += result.length;
    }
  }
  return written;
}

/** order by seq asc。 */
export async function listProfiles(db: Db): Promise<Profile[]> {
  return (await db.query<Row>('select * from profiles order by seq asc')).map(toProfile);
}

/** 不是 uuid 格式的參數直接回 null：交給資料庫會變成型別錯誤。 */
export async function findProfileByAuthUser(db: Db, authUserId: string): Promise<Profile | null> {
  if (!uuidFormat.test(authUserId)) return null;
  const found = await db.query<Row>('select * from profiles where auth_user_id = $1::uuid', [authUserId.toLowerCase()]);
  return found.length > 0 ? toProfile(found[0]) : null;
}
