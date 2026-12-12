import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { demoProfiles } from '../access.js';
import type { Db } from '../db/db.js';
import { seedDemo } from '../db/demo-store.js';
import { migrate } from '../db/migrate.js';
import { seedProfiles } from '../db/profile-store.js';
import { openTestDb } from '../db/testing.js';
import { createDemo, initialState } from '../demo.js';
import {
  assertLocalSupabaseTarget, planReset, resolveResetDir, sameDatabase, seedCase, seedDemoCases, seedPreflight,
} from './seed.js';

const now = () => Date.parse('2026-12-09T08:00:00+08:00');
const root = resolve('/repo/root');

test('seedCase：帳號、個案資料、授權都種進去，授權的帳號都在 profiles 裡（順序：profiles 先於授權）', async (t) => {
  const db = await openTestDb(t);
  assert.deepEqual(await seedCase(db, now), { profiles: 8, demo: true, access: true });
  const profiles = await db.query<{ id: string; auth_user_id: string; role: string }>(
    'select id, auth_user_id, role from profiles order by seq');
  assert.deepEqual(profiles.map(({ id, auth_user_id, role }) => [id, auth_user_id, role]),
    demoProfiles.map(({ id, authUserId, role }) => [id, authUserId, role]));
  const links = await db.query<{ account_id: string }>('select account_id from access_links order by seq desc');
  assert.deepEqual(links.map(({ account_id }) => account_id), ['family', 'care', 'coach', 'medical']);
  const [sessions] = await db.query<{ n: number }>('select count(*) as n from exercise_sessions');
  assert.equal(sessions.n, 24);
});

async function familyScopes(db: Db) {
  const [link] = await db.query<{ scopes: string[] }>(
    "select scopes from access_links where case_id = 'CP-001' and account_id = 'family'");
  return link.scopes;
}

test('空庫併發初始化：第一筆交易提交後另一個程序先跑完，仍由建案者一次寫入提醒授權', async (t) => {
  const db = await openTestDb(t);
  let second: Awaited<ReturnType<typeof seedCase>> | undefined;
  const firstDb: Db = {
    ...db,
    async transaction(fn) {
      const result = await db.transaction(fn);
      // PGlite 只有一條連線，在提交後、第一個程序繼續前讓第二個程序執行。
      second ??= await seedCase(db, now);
      return result;
    },
  };
  const first = await seedCase(firstDb, now);
  await seedCase(db, now);
  assert.deepEqual(await familyScopes(db), ['exercise-summary', 'care-status', 'reminder-manage']);
  assert.deepEqual(first, { profiles: 8, demo: true, access: true });
  assert.deepEqual(second, { profiles: 0, demo: false, access: false });
});

test('初次授權中途失敗會一併回滾新案，重試仍有示範提醒授權', async (t) => {
  const db = await openTestDb(t);
  await db.exec("alter table access_links add constraint reject_coach check (account_id <> 'coach')");
  await assert.rejects(seedCase(db, now), /reject_coach/);
  assert.deepEqual(await db.query('select id from cases'), []);
  await db.exec('alter table access_links drop constraint reject_coach');
  await seedCase(db, now);
  assert.deepEqual(await familyScopes(db), ['exercise-summary', 'care-status', 'reminder-manage']);
});

for (const id of ['family', 'elder']) {
  test(`新案的 ${id} 已綁定其他 Auth 帳號，不自動開放家屬管理提醒`, async (t) => {
    const db = await openTestDb(t);
    await seedProfiles(db, demoProfiles);
    await db.query("update profiles set auth_user_id = '00000000-0000-4000-8000-000000000099' where id = $1", [id]);
    await seedCase(db, now);
    assert.deepEqual(await familyScopes(db), ['exercise-summary', 'care-status']);
  });
}

test('新案的 elder 已改為其他角色，不自動開放家屬管理提醒', async (t) => {
  const db = await openTestDb(t);
  await seedProfiles(db, demoProfiles);
  await db.query("update profiles set role = 'care' where id = 'elder'");
  await seedCase(db, now);
  assert.deepEqual(await familyScopes(db), ['exercise-summary', 'care-status']);
});

test('既有 CP-001 只留下名冊，補種狀態與授權時也不自動開放家屬管理提醒', async (t) => {
  const db = await openTestDb(t);
  await db.query("insert into cases (id, created_at) values ('CP-001', $1)", [new Date(now()).toISOString()]);
  await seedCase(db, now);
  assert.deepEqual(await familyScopes(db), ['exercise-summary', 'care-status']);
});

test('補種既有王奶奶個案的授權時，不自動開放家屬管理提醒', async (t) => {
  const db = await openTestDb(t);
  await seedDemo(db, 'CP-001', new Date(now()).toISOString(), initialState);
  await seedDemoCases(db, now);
  assert.deepEqual(await familyScopes(db), ['exercise-summary', 'care-status']);
});

test('身分、分享授權與用藥表啟用 RLS，沒有開放直接讀寫的原則', async (t) => {
  const db = await openTestDb(t);
  const tables = await db.query<{ relname: string }>(`
    select relname from pg_class
    where oid in (
      'public.profiles'::regclass,
      'public.access_links'::regclass,
      'public.case_medications'::regclass,
      'public.medication_logs'::regclass
    )
      and relrowsecurity and not exists (select 1 from pg_policy where polrelid = pg_class.oid)
    order by relname`);
  assert.deepEqual(
    tables.map(({ relname }) => relname),
    ['access_links', 'case_medications', 'medication_logs', 'profiles'],
  );
});

test('舊庫升級（medications_seeded = false）由 seedDemoCases 補種用藥，0 用藥之 CP-010 亦標記 true 不重跑', async (t) => {
  const db = await openTestDb(t);
  await seedDemoCases(db, now);
  // 模擬舊庫：清空 CP-001 與 CP-010 用藥表並把 medications_seeded 設回 false
  await db.query(`delete from medication_logs where case_id in ('CP-001', 'CP-010')`);
  await db.query(`delete from case_medications where case_id in ('CP-001', 'CP-010')`);
  await db.query(`update case_state set medications_seeded = false where case_id in ('CP-001', 'CP-010')`);

  await seedDemoCases(db, () => now() + 1000);

  const [cp1Meds] = await db.query<{ n: number }>(`select count(*)::int as n from case_medications where case_id = 'CP-001'`);
  const [cp1Logs] = await db.query<{ n: number }>(`select count(*)::int as n from medication_logs where case_id = 'CP-001'`);
  const [cp10Meds] = await db.query<{ n: number }>(`select count(*)::int as n from case_medications where case_id = 'CP-010'`);
  const flags = await db.query<{ case_id: string; medications_seeded: boolean }>(
    `select case_id, medications_seeded from case_state where case_id in ('CP-001', 'CP-010') order by case_id`,
  );
  assert.equal(cp1Meds.n, 2);
  assert.equal(cp1Logs.n, 14);
  assert.equal(cp10Meds.n, 0);
  assert.deepEqual(flags, [
    { case_id: 'CP-001', medications_seeded: true },
    { case_id: 'CP-010', medications_seeded: true },
  ]);
});

test('seedCase 重跑：什麼都不再寫，已有的資料不被改', async (t) => {
  const db = await openTestDb(t);
  await seedCase(db, now);
  await db.query(`update profiles set name = '改過的名字' where id = 'elder'`);
  const [before] = await db.query<{ salt: string }>('select salt from case_state');
  assert.deepEqual(await seedCase(db, () => now() + 1000), { profiles: 0, demo: false, access: false });
  const [after] = await db.query<{ salt: string }>('select salt from case_state');
  assert.equal(after.salt, before.salt);
  const [elder] = await db.query<{ name: string }>(`select name from profiles where id = 'elder'`);
  assert.equal(elder.name, '改過的名字');
});

test('seedCase 的 caseId 參數：另一個個案各自種子', async (t) => {
  const db = await openTestDb(t);
  await seedCase(db, now);
  assert.deepEqual(await seedCase(db, now, 'CP-TEST'), { profiles: 0, demo: true, access: true });
  const [links] = await db.query<{ n: number }>(`select count(*) as n from access_links where case_id = 'CP-TEST'`);
  assert.equal(links.n, 4);
});

test('單案升級為十案時保留名單、個案資料與已撤回授權', async (t) => {
  const db = await openTestDb(t);
  await seedCase(db, now);
  await db.query("update cases set name = '王女士' where id = 'CP-001'");
  await db.query("update access_links set revoked_at = '2026-12-09T08:00:00+08:00' where case_id = 'CP-001' and account_id = 'coach'");
  const [before] = await db.query("select source_digest from case_state where case_id = 'CP-001'");
  assert.deepEqual(await seedDemoCases(db, now), { profiles: 0, demo: 9, access: 9 });
  assert.deepEqual(await seedDemoCases(db, now), { profiles: 0, demo: 0, access: 0 });
  const people = await db.query('select id, name, age from cases order by id');
  assert.deepEqual(people, [
    { id: 'CP-001', name: '王女士', age: 77 },
    { id: 'CP-002', name: '陳伯伯', age: 81 },
    { id: 'CP-003', name: '林阿姨', age: 72 },
    { id: 'CP-004', name: '李爺爺', age: 79 },
    { id: 'CP-005', name: '張奶奶', age: 80 },
    { id: 'CP-006', name: '吳爺爺', age: 84 },
    { id: 'CP-007', name: '黃伯伯', age: 69 },
    { id: 'CP-008', name: '蔡阿姨', age: 71 },
    { id: 'CP-009', name: '許爺爺', age: 86 },
    { id: 'CP-010', name: '劉奶奶', age: 75 },
  ]);
  const [after] = await db.query("select source_digest from case_state where case_id = 'CP-001'");
  assert.deepEqual(after, before);
  const [link] = await db.query("select revoked_at from access_links where case_id = 'CP-001' and account_id = 'coach'");
  assert.equal(link.revoked_at, '2026-12-09T08:00:00+08:00');
});

test('升級舊版自訂編號的王奶奶複本時，沿用原始場次、姓名及初始授權', async (t) => {
  const db = await openTestDb(t);
  const caseId = 'CP-003'; // 新建的同號示範個案會分享給醫療人員
  await seedDemo(db, caseId, new Date(now()).toISOString(), initialState);
  // 模擬上版尚無個案資料欄位的資料庫，讓實際 migration 升級舊場次與版本。
  await db.exec(`alter table cases drop column name, drop column age;
    alter table case_state drop column template_id;
    delete from supabase_migrations.schema_migrations where version = '20261209040000';`);
  await migrate(db);
  await seedDemoCases(db, now);
  const demo = await createDemo({ db, caseId, now });
  const { person, scenarioSessionId } = await demo.snapshot();
  assert.equal(person.id, caseId);
  assert.equal(person.name, '王奶奶');
  assert.equal(scenarioSessionId, 'TSX-012');
  assert.equal((await demo.verify({ role: 'elder', versionId: 'v1', mode: 'original' })).sourceValid, true);
  const links = await db.query<{ account_id: string }>('select account_id from access_links where case_id = $1 order by seq desc', [caseId]);
  assert.deepEqual(links.map(({ account_id }) => account_id), ['family', 'care', 'coach', 'medical']);
});

test('resolveResetDir：repo 根目錄之下的資料目錄可以', () => {
  assert.equal(resolveResetDir('.data/pglite', root), resolve(root, '.data/pglite'));
  assert.equal(resolveResetDir('./.data/other', root), resolve(root, '.data/other'));
  assert.equal(resolveResetDir(resolve(root, '.data/x'), root), resolve(root, '.data/x'));
});

test('resolveResetDir：根目錄之外、根目錄本身、空字串都拒絕', () => {
  for (const dir of ['../x', '..', '/tmp/x', '/', '.', './', '', '  ', '.data/../..', '.data/../../x']) {
    assert.throws(() => resolveResetDir(dir, root), /PGLITE_DIR/, JSON.stringify(dir));
  }
  // 名字剛好以兩個點開頭的目錄不是 .data，同樣拒絕（新規則：只允許 .data/ 之下）
  assert.throws(() => resolveResetDir('..data', root), /PGLITE_DIR/);
});

test('resolveResetDir：原始碼與版控目錄（含底下的路徑）都拒絕', () => {
  for (const dir of ['.git', 'server', 'server/db', 'web', 'shared', 'backend', 'supabase', 'node_modules/x', '.jocow']) {
    assert.throws(() => resolveResetDir(dir, root), /PGLITE_DIR/, dir);
  }
});

function tempRoot(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'careproof-reset-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return realpathSync(dir);
}

test('resolveResetDir（真實目錄）：.data 之下可以，其餘一律拒絕', (t) => {
  const real = tempRoot(t);
  for (const dir of ['server', 'web']) mkdirSync(join(real, dir));
  writeFileSync(join(real, 'package.json'), '{}');
  assert.equal(resolveResetDir('.data/pglite', real), join(real, '.data/pglite'));
  mkdirSync(join(real, '.data/exists'), { recursive: true });
  assert.equal(resolveResetDir('.data/exists', real), join(real, '.data/exists'));
  for (const dir of ['.data', '.', '..', '../x', real, join(real, 'server'), 'server', 'Server', '.Git', 'package.json',
    '.data/../server', '', '.data/']) {
    assert.throws(() => resolveResetDir(dir, real), /PGLITE_DIR/, JSON.stringify(dir));
  }
});

test('resolveResetDir：.data 是指向根目錄外面的 symlink 就拒絕', (t) => {
  const real = tempRoot(t);
  const outside = tempRoot(t);
  symlinkSync(outside, join(real, '.data'));
  assert.throws(() => resolveResetDir('.data/pglite', real), /PGLITE_DIR/);
  // .data 裡面的 symlink 指到外面也一樣
  const other = tempRoot(t);
  mkdirSync(join(other, '.data'));
  symlinkSync(outside, join(other, '.data/link'));
  assert.throws(() => resolveResetDir('.data/link', other), /PGLITE_DIR/);
  assert.throws(() => resolveResetDir('.data/link/sub', other), /PGLITE_DIR/);
});

test('resolveResetDir：目標存在但是檔案就拒絕', (t) => {
  const real = tempRoot(t);
  mkdirSync(join(real, '.data'));
  writeFileSync(join(real, '.data/pglite'), 'x');
  assert.throws(() => resolveResetDir('.data/pglite', real), /目錄/);
});

const supabaseEnv = {
  SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SECRET_KEY: 'sb_secret_x',
};

test('seedPreflight：缺 SUPABASE_URL、SUPABASE_SECRET_KEY、遠端沒有 SEED_ALLOW_REMOTE、遠端資料庫都丟錯', () => {
  assert.equal(seedPreflight(supabaseEnv).url, 'http://127.0.0.1:54321');
  assert.throws(() => seedPreflight({ SUPABASE_SECRET_KEY: 'k' }), /SUPABASE_URL/);
  assert.throws(() => seedPreflight({ SUPABASE_URL: 'http://127.0.0.1:54321' }), /SUPABASE_SECRET_KEY/);
  assert.throws(() => seedPreflight({ ...supabaseEnv, SUPABASE_URL: 'https://abc.supabase.co' }), /SEED_ALLOW_REMOTE/);
  assert.throws(() => seedPreflight({ ...supabaseEnv, DATABASE_URL: 'postgresql://u:p@db.remote.example:5432/postgres' }),
    /SEED_ALLOW_REMOTE/);
  assert.throws(() => seedPreflight({ ...supabaseEnv, DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db?host=db.remote.example' }),
    /SEED_ALLOW_REMOTE/);
  // 遠端資料庫有 SEED_ALLOW_REMOTE 與自訂密碼才放行
  const allowed = seedPreflight({
    ...supabaseEnv, DATABASE_URL: 'postgresql://u:p@db.remote.example:5432/postgres',
    SEED_ALLOW_REMOTE: '1', SEED_PASSWORD: 'a-long-custom-password',
  });
  assert.equal(allowed.passwordFor('elder'), 'a-long-custom-password');
});

test('planReset：檢查不過就丟錯，事先建好的 PGlite 目錄與標記檔都還在', (t) => {
  const real = tempRoot(t);
  const marker = join(real, '.data/pglite/marker');
  mkdirSync(join(real, '.data/pglite'), { recursive: true });
  writeFileSync(marker, 'keep');
  const pglite = { PGLITE_DIR: '.data/pglite' };
  assert.throws(() => planReset({ ...pglite, SUPABASE_SECRET_KEY: 'k' }, real, ''), /SUPABASE_URL/);
  assert.throws(() => planReset({ ...pglite, SUPABASE_URL: supabaseEnv.SUPABASE_URL }, real, ''), /SUPABASE_SECRET_KEY/);
  assert.throws(() => planReset({ ...pglite, ...supabaseEnv, SUPABASE_URL: 'https://abc.supabase.co' }, real, ''), /SEED_ALLOW_REMOTE/);
  assert.throws(() => planReset({ ...supabaseEnv, PGLITE_DIR: 'server' }, real, ''), /PGLITE_DIR/);
  assert.equal(readFileSync(marker, 'utf8'), 'keep');
  // 檢查都過：計畫是刪這個目錄，但 planReset 自己不刪
  assert.deepEqual(planReset({ ...pglite, ...supabaseEnv }, real, ''), { kind: 'pglite', dir: join(real, '.data/pglite') });
  assert.equal(readFileSync(marker, 'utf8'), 'keep');
  // 沒設 PGLITE_DIR 用預設
  assert.deepEqual(planReset({ ...supabaseEnv, DATABASE_URL: '', PGLITE_DIR: '' }, real, ''),
    { kind: 'pglite', dir: join(real, '.data/pglite') });
});

const localDb = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const localStatus = `API_URL="http://127.0.0.1:54321"\nDB_URL="${localDb}"`;

test('planReset：PGLITE_DIR 在 .data/ 之外拒絕並說明；有 DATABASE_URL 時只認本機', (t) => {
  const real = tempRoot(t);
  assert.throws(() => planReset({ ...supabaseEnv, PGLITE_DIR: 'elsewhere' }, real, ''), /其他位置請自己刪/);
  assert.deepEqual(planReset({ ...supabaseEnv, DATABASE_URL: localDb }, real, localStatus), { kind: 'supabase', databaseUrl: localDb });
  const remote = { SEED_ALLOW_REMOTE: '1', SEED_PASSWORD: 'a-long-custom-password' };
  assert.throws(() => planReset({ ...supabaseEnv, ...remote, DATABASE_URL: 'postgresql://u:p@db.remote.example/x' }, real, localStatus), /只給本機/);
  assert.throws(() => planReset({ ...supabaseEnv, ...remote, DATABASE_URL: localDb + '?host=db.remote.example' }, real, localStatus), /只給本機/);
  assert.throws(() => planReset({ ...supabaseEnv, ...remote, DATABASE_URL: localDb + '?port=5432' }, real, localStatus), /只給本機/);
});

test('planReset：DATABASE_URL 和 supabase status 的 DB_URL 不一致就丟錯（計畫裡就擋掉，不會走到 db reset）', (t) => {
  const real = tempRoot(t);
  const refused = /不是本機 Supabase/;
  assert.throws(() => planReset({ ...supabaseEnv, DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/postgres' },
    real, localStatus), refused);
  assert.throws(() => planReset({ ...supabaseEnv, DATABASE_URL: localDb }, real, 'API_URL="x"'), refused);
  assert.throws(() => planReset({ ...supabaseEnv, DATABASE_URL: localDb }, real, ''), refused);
  // localhost 與 127.0.0.1 視為同一個
  const viaLocalhost = 'postgresql://postgres:postgres@localhost:54322/postgres';
  assert.deepEqual(planReset({ ...supabaseEnv, DATABASE_URL: viaLocalhost }, real, localStatus),
    { kind: 'supabase', databaseUrl: viaLocalhost });
});

test('planReset：SUPABASE_URL 是遠端就拒絕，即使 SEED_ALLOW_REMOTE=1 加合格密碼；PGlite 模式的目錄還在', (t) => {
  const real = tempRoot(t);
  const marker = join(real, '.data/pglite/marker');
  mkdirSync(join(real, '.data/pglite'), { recursive: true });
  writeFileSync(marker, 'keep');
  const remote = {
    SUPABASE_URL: 'https://abc.supabase.co', SUPABASE_SECRET_KEY: 'k',
    SEED_ALLOW_REMOTE: '1', SEED_PASSWORD: 'a-long-custom-password',
  };
  assert.throws(() => planReset({ ...remote, PGLITE_DIR: '.data/pglite' }, real, ''), /只給本機.*SUPABASE_URL/);
  assert.throws(() => planReset({ ...remote, DATABASE_URL: localDb }, real, localStatus), /只給本機.*SUPABASE_URL/);
  assert.equal(readFileSync(marker, 'utf8'), 'keep');
});

test('sameDatabase：主機、埠、資料庫名稱都一致才算同一個，localhost 與 127.0.0.1 相同', () => {
  const base = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
  assert.equal(sameDatabase(base, base), true);
  assert.equal(sameDatabase(base, 'postgresql://other:pw@localhost:54322/postgres'), true);
  assert.equal(sameDatabase(base, 'postgresql://postgres:postgres@127.0.0.1:54323/postgres'), false);
  assert.equal(sameDatabase(base, 'postgresql://postgres:postgres@127.0.0.1:54322/other'), false);
  assert.equal(sameDatabase(base, 'postgresql://postgres:postgres@10.0.0.5:54322/postgres'), false);
  assert.equal(sameDatabase(base, 'not a url'), false);
});

test('sameDatabase：任一邊帶 host、hostaddr、port 查詢參數都確認不了，算不同', () => {
  const base = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
  for (const query of ['?host=db.remote.example', '?hostaddr=10.0.0.5', '?port=5432', '?port=54322']) {
    assert.equal(sameDatabase(base + query, base), false, query);
    assert.equal(sameDatabase(base, base + query), false, query);
    assert.equal(sameDatabase(base + query, base + query), false, query);
  }
});

test('assertLocalSupabaseTarget：DATABASE_URL 必須是 supabase status 的 DB_URL', () => {
  const status = 'API_URL="http://127.0.0.1:54321"\nDB_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres"';
  assertLocalSupabaseTarget('postgresql://postgres:postgres@localhost:54322/postgres', status);
  const refused = /不是本機 Supabase/;
  assert.throws(() => assertLocalSupabaseTarget('postgresql://postgres:postgres@127.0.0.1:5432/postgres', status), refused);
  assert.throws(() => assertLocalSupabaseTarget('postgresql://postgres:postgres@127.0.0.1:54322/mine', status), refused);
  assert.throws(() => assertLocalSupabaseTarget('postgresql://postgres:postgres@127.0.0.1:54322/postgres', 'API_URL="x"'), refused);
  assert.throws(() => assertLocalSupabaseTarget(
    'postgresql://postgres:postgres@127.0.0.1:54322/postgres?host=db.remote.example', status), refused);
  // port 參數會蓋掉網址裡的埠：即使它指到一樣的埠、或根本不同的埠，都拒絕
  assert.throws(() => assertLocalSupabaseTarget(
    'postgresql://postgres:postgres@127.0.0.1:54322/postgres?port=5432', status), refused);
  assert.throws(() => assertLocalSupabaseTarget(
    'postgresql://postgres:postgres@127.0.0.1:54322/postgres?port=54322', status), refused);
  assert.throws(() => assertLocalSupabaseTarget(
    'postgresql://postgres:postgres@127.0.0.1:54322/postgres?hostaddr=10.0.0.5', status), refused);
});
