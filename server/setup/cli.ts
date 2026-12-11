import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { demoProfiles } from '../access.js';
import { openDb, type Db } from '../db/db.js';
import { loadLocalEnv } from '../env.js';
import { migrate } from '../db/migrate.js';
import { listProfiles } from '../db/profile-store.js';
import { checkLogins, emailOf, ensureAuthUsers, passwordSource } from './auth-users.js';
import { envFileMismatches, renderEnvFile, statusFailureMessage, writeEnvFile } from './env-file.js';
import {
  defaultPgliteDir, planReset, requireVar, seedDemoCases, seedPreflight, supabaseHint,
} from './seed.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const usage = '用法：tsx server/setup/cli.ts <env [--pglite] [--force] | migrate | seed | reset | check>';

class UsageError extends Error {}

const required = (name: string, hint: string) => requireVar(process.env, name, hint);

// Windows 的 npx 是 npx.cmd。不用 shell 時 spawn 會 ENOENT，狀態就讀不到。
function npxRun(): { command: string; shell: boolean } {
  return process.platform === 'win32' ? { command: 'npx.cmd', shell: true } : { command: 'npx', shell: false };
}

async function supabaseStatus(): Promise<string> {
  const npx = npxRun();
  try {
    return (await promisify(execFile)(npx.command, ['supabase', 'status', '-o', 'env'], { cwd: root, shell: npx.shell, windowsHide: true })).stdout;
  } catch (error) {
    // 不用 error.message：它含完整指令；只取 stderr
    throw new Error(statusFailureMessage(error instanceof Error ? Reflect.get(error, 'stderr') : undefined), { cause: error });
  }
}

/** 和後端主機一樣：兩個變數都沒設時退回本機 PGlite。 */
function databaseEnv(): NodeJS.ProcessEnv {
  return process.env.DATABASE_URL || process.env.PGLITE_DIR
    ? process.env
    : { ...process.env, PGLITE_DIR: defaultPgliteDir };
}

async function openCliDb(): Promise<Db> {
  const env = databaseEnv();
  if (!env.DATABASE_URL && env.PGLITE_DIR) mkdirSync(env.PGLITE_DIR, { recursive: true });
  return openDb(env);
}

async function withDb<T>(run: (db: Db) => Promise<T>): Promise<T> {
  const db = await openCliDb();
  try {
    return await run(db);
  } finally {
    await db.close();
  }
}

async function writeEnv(args: string[]) {
  const file = resolve(root, '.env.local');
  const status = await supabaseStatus();
  if (existsSync(file) && !args.includes('--force')) {
    const mismatches = envFileMismatches(readFileSync(file, 'utf8'), status);
    if (mismatches.length > 0) {
      throw new Error(`.env.local 和目前的本機 Supabase 不一致（${mismatches.join('、')}）：請執行 npm run db:env -- --force`);
    }
    console.log('.env.local 已經存在且和目前的本機 Supabase 一致，沒有覆寫；要重新產生請加 --force。');
    return;
  }
  writeEnvFile(file, renderEnvFile(status, { pglite: args.includes('--pglite') }));
  console.log('已寫入 .env.local（權限 600，內容不顯示）。');
}

async function runMigrate(db: Db) {
  const applied = await migrate(db);
  console.log(applied.length > 0 ? `已套用 migration：${applied.join('、')}` : 'migration 都已套用。');
}

async function runSeed() {
  // 先確認遠端保護與必要變數，再動資料庫
  const { url, secretKey, passwordFor } = seedPreflight(process.env);

  const results = await withDb(async (db) => {
    await runMigrate(db);
    // 新案的示範授權只涵蓋建立授權當時已存在的 Auth 帳號。
    const accounts = await ensureAuthUsers({ url, secretKey, passwordFor, profiles: demoProfiles });
    const seeded = await seedDemoCases(db, Date.now);
    console.log(`新建立 ${seeded.profiles} 筆帳號、${seeded.demo} 位長輩的示範資料、${seeded.access} 位長輩的初始授權。`);
    return accounts;
  });

  for (const { username, outcome } of results) {
    console.log(`  ${emailOf(username)}：${outcome === 'created' ? '已建立' : '已更新'}`);
  }
  console.log(process.env.SEED_PASSWORD ? '密碼是 SEED_PASSWORD 的值。' : '密碼是預設的示範密碼，見 README。');
}

function runCommand(command: string, args: string[], shell = false) {
  return new Promise<void>((done, fail) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', shell, windowsHide: true });
    child.on('error', fail);
    child.on('close', (code) => (code === 0 ? done() : fail(new Error(`${command} ${args.join(' ')} 結束碼 ${code}`))));
  });
}

async function runReset() {
  // 所有檢查都在動手之前；計畫之後只照著做
  const plan = planReset(process.env, root, process.env.DATABASE_URL ? await supabaseStatus() : '');
  if (plan.kind === 'supabase') {
    const npx = npxRun();
    await runCommand(npx.command, ['supabase', 'db', 'reset'], npx.shell);
  } else {
    rmSync(plan.dir, { recursive: true, force: true });
    console.log('已刪除 PGlite 資料目錄。');
  }
  await runSeed();
}

async function runCheck() {
  const url = required('SUPABASE_URL', supabaseHint).replace(/\/+$/, '');
  const publishableKey = required('SUPABASE_PUBLISHABLE_KEY', supabaseHint);
  const passwordFor = passwordSource(url, process.env);
  const logins = await checkLogins({ url, publishableKey, passwordFor, profiles: demoProfiles });
  const stored = await withDb(listProfiles);

  let failed = false;
  console.log('角色\t帳號\tAuth 登入\tprofiles');
  for (const [index, expected] of demoProfiles.entries()) {
    const login = logins[index];
    const row = stored.find(({ id }) => id === expected.id);
    const matches = row?.authUserId === expected.authUserId && row.role === expected.role
      && row.username === expected.username;
    failed ||= !login.ok || !matches;
    console.log([expected.role, expected.username, login.ok ? '通過' : `失敗：${login.reason}`,
      matches ? '對得上' : '對不上'].join('\t'));
  }
  if (failed) process.exitCode = 1;
}

async function main(argv: string[]) {
  const [command, ...args] = argv;
  loadLocalEnv(root);
  // PGLITE_DIR 與 migration 目錄都以 repo 根目錄為準
  process.chdir(root);
  switch (command) {
    case 'env': return writeEnv(args);
    case 'migrate': return withDb(runMigrate);
    case 'seed': return runSeed();
    case 'reset': return runReset();
    case 'check': return runCheck();
    default: throw new UsageError(usage);
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof UsageError ? error.message : '錯誤：' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = error instanceof UsageError ? 2 : 1;
});
