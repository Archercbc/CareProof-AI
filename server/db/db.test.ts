import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { openDb, openPg } from './db.js';
import type { Db } from './db.js';
import { migrate } from './migrate.js';
import { openTestDb } from './testing.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const onlyPostgres = { skip: testDatabaseUrl ? false : '沒有 TEST_DATABASE_URL，PGlite 單連線下沒有意義' };

async function tempDir(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'careproof-db-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function migrationDir(t: TestContext, files: Record<string, string>) {
  const dir = await tempDir(t);
  for (const [name, sql] of Object.entries(files)) await writeFile(join(dir, name), sql);
  return dir;
}

async function caseCount(db: Db) {
  const [row] = await db.query<{ n: number }>('select count(*) as n from cases');
  return row.n;
}

async function tableExists(db: Db, name: string) {
  const [row] = await db.query<{ found: string | null }>('select to_regclass($1)::text as found', [name]);
  return row.found !== null;
}

async function appliedVersions(db: Db) {
  const rows = await db.query<{ version: string }>('select version from supabase_migrations.schema_migrations');
  return rows.map((row) => row.version).sort();
}

// 隨專案出貨的 migration 版本，從目錄推導，新增 migration 不必改測試
async function shippedVersions() {
  const files = await readdir(join(process.cwd(), 'supabase/migrations'));
  return files.filter((file) => file.endsWith('.sql')).map((file) => file.slice(0, 14)).sort();
}

test('transaction：fn 丟錯時回滾，而且錯誤往外丟', async (t) => {
  const db = await openTestDb(t);
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.query('insert into cases (id, created_at) values ($1, $2)', ['A', '2026-12-09T08:00:00+08:00']);
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal(await caseCount(db), 0);
});

test('transaction：成功時提交，並回傳 fn 的結果', async (t) => {
  const db = await openTestDb(t);
  const result = await db.transaction(async (tx) => {
    await tx.query('insert into cases (id, created_at) values ($1, $2)', ['A', '2026-12-09T08:00:00+08:00']);
    return 'done';
  });
  assert.equal(result, 'done');
  assert.equal(await caseCount(db), 1);
});

test('transaction：交易內的查詢走同一條連線（需要 TEST_DATABASE_URL）', onlyPostgres, async (t) => {
  const db = await openTestDb(t);
  await db.transaction(async (tx) => {
    await tx.query('insert into cases (id, created_at) values ($1, $2)', ['A', '2026-12-09T08:00:00+08:00']);
    assert.equal(await caseCount(tx), 1);
    assert.equal(await caseCount(db), 0);
  });
  assert.equal(await caseCount(db), 1);
});

test('openPg：閒置連線被資料庫斷掉後，下一次查詢仍然成功（需要 TEST_DATABASE_URL）', onlyPostgres, async (t) => {
  const db = await openTestDb(t);
  const admin = openPg(testDatabaseUrl as string);
  t.after(() => admin.close());
  const [{ name }] = await db.query<{ name: string }>('select current_database() as name');
  await admin.query('select pg_terminate_backend(pid) from pg_stat_activity where datname = $1', [name]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(await db.query('select 1 as x'), [{ x: 1 }]);
});

test('transaction：連線在交易中被斷掉時 reject，而且之後的查詢仍然成功（需要 TEST_DATABASE_URL）', onlyPostgres, async (t) => {
  const db = await openTestDb(t);
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.query('select pg_terminate_backend(pg_backend_pid())');
    }),
    /terminating connection/,
  );
  assert.deepEqual(await db.query('select 1 as x'), [{ x: 1 }]);
});

test('transaction：在 tx 上再開交易會被拒絕', async (t) => {
  const db = await openTestDb(t);
  await db.transaction(async (tx) => {
    await assert.rejects(tx.transaction(async () => 'nested'), /交易/);
  });
});

test('migrate：失敗的 migration 不留下半個表，也不記成已套用', async (t) => {
  const db = await openTestDb(t);
  const dir = await migrationDir(t, {
    '20270101000000_first.sql': 'create table first_t (id int);',
    '20270101000001_second.sql': 'create table half_t (id int);\nselec bad;',
  });
  await assert.rejects(migrate(db, dir));
  assert.equal(await tableExists(db, 'first_t'), true);
  assert.equal(await tableExists(db, 'half_t'), false);
  assert.deepEqual(await appliedVersions(db), [...(await shippedVersions()), '20270101000000']);
});

test('migrate：SQL 成功但追蹤表寫入失敗時，SQL 的結果也回滾', async (t) => {
  const db = await openTestDb(t);
  const dir = await migrationDir(t, {
    '20270201000000_a.sql': 'create table dup_a (id int);',
    '20270201000000_b.sql': 'create table dup_b (id int);',
  });
  await assert.rejects(migrate(db, dir));
  assert.equal(await tableExists(db, 'dup_a'), true);
  assert.equal(await tableExists(db, 'dup_b'), false);
});

test('migrate：已套用的版本不會重複執行', async (t) => {
  const db = await openTestDb(t);
  assert.deepEqual(await migrate(db), []);
  assert.deepEqual(await migrate(db), []);
  assert.deepEqual(await appliedVersions(db), await shippedVersions());
});

test('migrate：第一次套用回傳新版本，之後同一個目錄不再套用', async (t) => {
  const db = await openTestDb(t);
  const dir = await migrationDir(t, { '20270301000000_extra.sql': 'create table extra_t (id int);' });
  assert.deepEqual(await migrate(db, dir), ['20270301000000']);
  assert.deepEqual(await migrate(db, dir), []);
});

test('migrate：檔名不合規的 .sql 會丟錯，不會默默跳過', async (t) => {
  const db = await openTestDb(t);
  const dir = await migrationDir(t, { 'bad.sql': 'create table bad_t (id int);' });
  await assert.rejects(migrate(db, dir), /bad\.sql/);
  assert.equal(await tableExists(db, 'bad_t'), false);
});

test('兩個驅動回給業務邏輯的 JS 值一致', async (t) => {
  const db = await openTestDb(t);
  const [row] = await db.query(
    `select 'a'::text as t, 1::integer as i, true as b, '{"k": 1}'::jsonb as j,
       array['x', 'y']::text[] as a, null::text as n, count(*) as c from cases`,
  );
  assert.deepEqual(row, { t: 'a', i: 1, b: true, j: { k: 1 }, a: ['x', 'y'], n: null, c: 0 });
});

test('參數：text[] 與 jsonb 可以當參數寫入再讀回', async (t) => {
  const db = await openTestDb(t);
  const [row] = await db.query('select $1::text[] as a, $2::jsonb as j', [['x', 'y'], JSON.stringify({ k: 1 })]);
  assert.deepEqual(row, { a: ['x', 'y'], j: { k: 1 } });
});

test('openDb：兩個變數都沒有時丟錯，訊息寫出兩個變數名稱', async () => {
  await assert.rejects(openDb({}), (error: Error) => {
    assert.match(error.message, /DATABASE_URL/);
    assert.match(error.message, /PGLITE_DIR/);
    return true;
  });
});

test('openDb：有 DATABASE_URL 就用 PostgreSQL，不是記憶體', async () => {
  const db = await openDb({ DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none', PGLITE_DIR: '/nonexistent' });
  await assert.rejects(db.query('select 1'), /ECONNREFUSED|connect/i);
  await db.close();
});

test('openDb：PGLITE_DIR 的資料在關閉再開之後還在', async (t) => {
  const dir = join(await tempDir(t), 'data');
  await mkdir(dir);
  const first = await openDb({ PGLITE_DIR: dir });
  await first.exec('create table kept (id text)');
  await first.query('insert into kept (id) values ($1)', ['A']);
  await first.close();
  const second = await openDb({ PGLITE_DIR: dir });
  t.after(() => second.close());
  assert.deepEqual(await second.query('select id from kept'), [{ id: 'A' }]);
});

test('openTestDb：結束後 careproof_test_* 資料庫被清掉（需要 TEST_DATABASE_URL）', onlyPostgres, async (t) => {
  const admin = openPg(testDatabaseUrl as string);
  t.after(() => admin.close());
  let name = '';
  await t.test('子測試', async (sub) => {
    const db = await openTestDb(sub);
    const [row] = await db.query<{ name: string }>('select current_database() as name');
    name = row.name;
    assert.match(name, /^careproof_test_[0-9a-f]+$/);
  });
  const rows = await admin.query('select 1 from pg_database where datname = $1', [name]);
  assert.deepEqual(rows, []);
});
