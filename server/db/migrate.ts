import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Db } from './db.js';

const fileName = /^(\d{14})_(.+)\.sql$/;

type Migration = { version: string; name: string; file: string };

async function listMigrations(dir: string): Promise<Migration[]> {
  const files = (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort();
  return files.map((file) => {
    const match = fileName.exec(file);
    if (!match) throw new Error(`migration 檔名不符合 <14 位數字>_<name>.sql：${file}`);
    return { version: match[1], name: match[2], file };
  });
}

export async function migrate(db: Db, dir = resolve(process.cwd(), 'supabase/migrations')): Promise<string[]> {
  const migrations = await listMigrations(dir);
  // 追蹤表和 Supabase CLI 用同一張，supabase db reset 套過的版本會被跳過
  await db.exec('create schema if not exists supabase_migrations');
  await db.exec(`create table if not exists supabase_migrations.schema_migrations (
    version text not null primary key, statements text[], name text)`);
  const applied = new Set(
    (await db.query<{ version: string }>('select version from supabase_migrations.schema_migrations'))
      .map((row) => row.version),
  );
  const done: string[] = [];
  for (const { version, name, file } of migrations) {
    if (applied.has(version)) continue;
    const sql = await readFile(join(dir, file), 'utf8');
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query(
        'insert into supabase_migrations.schema_migrations (version, statements, name) values ($1, $2, $3)',
        [version, [sql], name],
      );
    });
    done.push(version);
  }
  return done;
}
