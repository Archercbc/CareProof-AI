import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { defaultCaseId, demoProfiles, initialLinks } from '../access.js';
import { seedAccessIn } from '../db/access-store.js';
import { ensureCase } from '../db/cases.js';
import type { Db } from '../db/db.js';
import { backfillMedicationsIn, seedDemoIn } from '../db/demo-store.js';
import { seedProfiles } from '../db/profile-store.js';
import { demoCaseSeeds, initialState, seedForCase, storedCaseSeed } from '../demo.js';
import {
  databaseTarget, isLocalDatabaseUrl, isLocalUrl, passwordSource, type PasswordFor, type SeedEnv,
} from './auth-users.js';
import { parseStatus } from './env-file.js';

export const defaultPgliteDir = '.data/pglite';
export const supabaseHint = '先執行 npm run db:env 產生 .env.local。';

export type SeedResult = { profiles: number; demo: boolean; access: boolean };

/**
 * 把示範帳號、個案、授權種子寫進資料庫；每一段都是「空的才寫」，重跑不改已有資料。
 * 順序固定：授權與具名紀錄的外鍵指向 profiles，所以 profiles 先，授權最後。
 */
export async function seedCase(db: Db, now: () => number, caseId = defaultCaseId): Promise<SeedResult> {
  const profiles = await seedProfiles(db, demoProfiles);
  return { profiles, ...await seedCaseRecords(db, now(), caseId) };
}

async function seedCaseRecords(db: Db, startedAt: number, caseId: string) {
  const createdAt = new Date(startedAt).toISOString();
  const seed = seedForCase(caseId);
  // 建案與初始授權一起提交，避免另一個初始化程序搶先把新案當作舊案。
  return db.transaction(async (tx) => {
    const newCase = await ensureCase(tx, caseId, createdAt);
    const demo = await seedDemoIn(tx, caseId, initialState(seed), seed.person);
    if (!demo) {
      // 舊庫升級：僅在 medications_seeded = false 時補種對應 template 之用藥與服藥紀錄
      const saved = await storedCaseSeed(tx, caseId);
      await backfillMedicationsIn(tx, caseId, saved.medications, saved.medicationLogs);
    }
    const access = await seedAccessIn(tx, caseId, createdAt, async () => {
      // 舊版自訂 caseId 可能撞到新示範編號，初始化授權要跟已存的個案走。
      const saved = demo ? seed : await storedCaseSeed(tx, caseId);
      return initialLinks(tx, caseId, startedAt, saved.sharedWith, newCase);
    });
    return { demo, access };
  });
}

export async function seedDemoCases(db: Db, now: () => number) {
  const profiles = await seedProfiles(db, demoProfiles);
  const totals = { profiles, demo: 0, access: 0 };
  const startedAt = now();
  for (const { person } of demoCaseSeeds) {
    const seeded = await seedCaseRecords(db, startedAt, person.id);
    totals.demo += Number(seeded.demo);
    totals.access += Number(seeded.access);
  }
  return totals;
}

/** 解開 symlink；路徑還不存在時，解開它最近的已存在上層，再接回不存在的部分。 */
function realpathLoose(path: string): string {
  const missing: string[] = [];
  for (let current = path; ; ) {
    try {
      return join(realpathSync(current), ...missing);
    } catch (error) {
      const code = error instanceof Error ? Reflect.get(error, 'code') : undefined;
      const parent = dirname(current);
      if ((code !== 'ENOENT' && code !== 'ENOTDIR') || parent === current) throw error;
      missing.unshift(basename(current));
      current = parent;
    }
  }
}

/**
 * reset 要刪的 PGlite 資料目錄：只允許 repo 根目錄的 .data/ 之下（不含 .data 本身）。
 * 比對前先把根目錄與目標解開 symlink；目標存在時必須是目錄。
 * 回傳解析後的真實路徑（刪除一律用它）；不合格就丟錯。
 */
export function resolveResetDir(pgliteDir: string, root: string): string {
  if (pgliteDir.trim() === '') throw new Error('PGLITE_DIR 是空的，拒絕刪除。');
  const dataDir = join(realpathLoose(root), '.data');
  const target = realpathLoose(resolve(root, pgliteDir));
  const inside = relative(dataDir, target);
  if (inside === '' || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) {
    throw new Error(`PGLITE_DIR（${pgliteDir}）不在 repo 根目錄的 .data/ 底下：reset 只刪 .data/ 底下的目錄；其他位置請自己刪。`);
  }
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error(`PGLITE_DIR（${pgliteDir}）不是目錄，拒絕刪除。`);
  return target;
}

export function requireVar(env: SeedEnv, name: string, hint: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} 沒有設定：${hint}`);
  return value;
}

export type SeedPreflight = { url: string; secretKey: string; passwordFor: PasswordFor };

/**
 * seed 的前置檢查：必要變數、遠端保護（SUPABASE_URL 與 DATABASE_URL 都要檢查）。
 * 不寫入、不刪除任何東西；seed 與 reset 在動手之前都先呼叫它。
 */
export function seedPreflight(env: SeedEnv): SeedPreflight {
  const url = requireVar(env, 'SUPABASE_URL', supabaseHint).replace(/\/+$/, '');
  const secretKey = requireVar(env, 'SUPABASE_SECRET_KEY', `${supabaseHint}（secret key 只有 seed 腳本用）`);
  const passwordFor = passwordSource(url, env, env.DATABASE_URL || undefined);
  return { url, secretKey, passwordFor };
}

export type ResetPlan =
  | { kind: 'supabase'; databaseUrl: string }
  | { kind: 'pglite'; dir: string };

/**
 * reset 的計畫：先過 seed 的前置檢查，再決定要重設什麼；不做任何寫入或刪除，不合格就丟錯。
 * reset 只給本機：SUPABASE_URL 一定要是本機（SEED_ALLOW_REMOTE 也不放行）；有 DATABASE_URL 時，
 * 它必須就是 statusOutput（supabase status -o env 的輸出）裡的 DB_URL，PGlite 模式不看 statusOutput。
 */
export function planReset(env: SeedEnv, root: string, statusOutput: string): ResetPlan {
  const { url } = seedPreflight(env);
  if (!isLocalUrl(url)) throw new Error('reset 只給本機使用：SUPABASE_URL 不是本機，拒絕執行。');
  const databaseUrl = env.DATABASE_URL;
  if (databaseUrl) {
    if (!isLocalDatabaseUrl(databaseUrl)) throw new Error('reset 只給本機使用：DATABASE_URL 的主機不是本機，拒絕執行。');
    assertLocalSupabaseTarget(databaseUrl, statusOutput);
    return { kind: 'supabase', databaseUrl };
  }
  return { kind: 'pglite', dir: resolveResetDir(env.PGLITE_DIR || defaultPgliteDir, root) };
}

/** 兩個資料庫連線字串指的是不是同一個資料庫：比主機、埠、資料庫名稱（localhost 與 127.0.0.1 相同）；任一個確認不了就不同。 */
export function sameDatabase(a: string, b: string): boolean {
  const left = databaseTarget(a);
  const right = databaseTarget(b);
  return left !== null && right !== null
    && left.host === right.host && left.port === right.port && left.database === right.database;
}

/** reset 重設的是本機 Supabase：DATABASE_URL 必須就是 supabase status 的 DB_URL，否則丟錯。 */
export function assertLocalSupabaseTarget(databaseUrl: string, statusOutput: string): void {
  const local = parseStatus(statusOutput).get('DB_URL');
  if (!local || !isLocalDatabaseUrl(databaseUrl) || !sameDatabase(databaseUrl, local)) {
    throw new Error('DATABASE_URL 指的不是本機 Supabase 的資料庫，reset 只重設本機 Supabase。');
  }
}
