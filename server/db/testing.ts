import { randomBytes } from 'node:crypto';
import type { TestContext } from 'node:test';
import { openPg, openPglite } from './db.js';
import type { Db } from './db.js';
import { migrate } from './migrate.js';

async function openTestPg(t: TestContext, adminUrl: string): Promise<Db> {
  const name = `careproof_test_${randomBytes(8).toString('hex')}`;
  const admin = openPg(adminUrl);
  let db: Db | undefined;
  // 先登記清理再建庫：之後任何一步失敗，已開的連線與已建的庫都會被清掉。只清這次自己建的那一個。
  t.after(async () => {
    try {
      await db?.close();
    } finally {
      try {
        await admin.exec(`drop database if exists ${name} with (force)`);
      } finally {
        await admin.close();
      }
    }
  });
  await admin.exec(`create database ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  db = openPg(url.toString());
  return db;
}

export async function openTestDb(t: TestContext): Promise<Db> {
  const adminUrl = process.env.TEST_DATABASE_URL;
  let db: Db;
  if (adminUrl) {
    db = await openTestPg(t, adminUrl);
  } else {
    db = await openPglite();
    t.after(() => db.close());
  }
  await migrate(db);
  return db;
}
