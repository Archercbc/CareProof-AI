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

/** 每一筆 insert ... on conflict (id) do nothing；不更新既有列。回傳這次新寫入的筆數。 */
export async function seedProfiles(db: Db, profiles: readonly Profile[]): Promise<number> {
  let written = 0;
  for (const profile of profiles) {
    const inserted = await db.query(
      `insert into profiles (id, auth_user_id, username, name, role, organization, scopes)
       values ($1::text, $2::uuid, $3::text, $4::text, $5::text, $6::text, $7::text[])
       on conflict (id) do nothing
       returning id`,
      [profile.id, profile.authUserId, profile.username, profile.name, profile.role, profile.organization,
        profile.scopes],
    );
    written += inserted.length;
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
