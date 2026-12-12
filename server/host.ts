import { existsSync, mkdirSync } from 'node:fs';
import type { ApiError } from '../shared/demo.js';
import { createApp } from './app.js';
import { createSupabaseAuthenticator } from './auth.js';
import { openDb, openPg, type Db } from './db/db.js';
import { migrate } from './db/migrate.js';
import { runEncouragement } from './encouragement.js';
import { loadLocalEnv } from './env.js';
import { createPhonePush } from './push.js';
import { deliverDue } from './reminders.js';

type App = Awaited<ReturnType<typeof createApp>>;

/** 只跑一次的快取格：並行呼叫共用同一個 promise；失敗會清掉，下一次呼叫重試。 */
export type Slot<T> = { promise?: Promise<T> };

export function once<T>(slot: Slot<T>, start: () => Promise<T>): Promise<T> {
  if (!slot.promise) {
    const starting = start();
    slot.promise = starting;
    starting.catch(() => {
      if (slot.promise === starting) slot.promise = undefined;
    });
  }
  return slot.promise;
}

// next dev 熱重載會重新載入這個模組；資料庫那一段放在 globalThis，整個行程只開一次。
// authenticator 與 app 放在模組層級，模組重新載入時自然重建，才會用到新的後端程式。
declare global {
  var careproofDb: Slot<Db> | undefined;
  var careproofPushAuthDb: Db | undefined;
  var careproofPushTimer: NodeJS.Timeout | undefined;
}

const appSlot: Slot<App> = {};

function phonePush() {
  if (existsSync('.env.push.local')) process.loadEnvFile('.env.push.local');
  try {
    return createPhonePush(process.env);
  } catch {
    console.error('手機推播設定錯誤，請檢查 VAPID 金鑰與聯絡網址。');
    return undefined;
  }
}

function getDb() {
  globalThis.careproofDb ??= {};
  return once(globalThis.careproofDb, startDb);
}

// PGlite 或分庫部署時，帳號狀態仍須向 Supabase 所在的資料庫查詢。
function getPushAuthDb(db: Db) {
  const url = process.env.PUSH_AUTH_DATABASE_URL;
  if (!url) return db;
  if (!globalThis.careproofPushAuthDb) {
    globalThis.careproofPushAuthDb = openPg(url);
    closeOnShutdown(globalThis.careproofPushAuthDb);
  }
  return globalThis.careproofPushAuthDb;
}

export function startReminderScheduler() {
  if (globalThis.careproofPushTimer) return;
  loadLocalEnv();
  const push = phonePush();
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const db = await getDb();
      const checkedAt = Date.now();
      const authDb = getPushAuthDb(db);
      await runEncouragement(db, checkedAt, authDb).catch(() => {
        console.error('本輪運動鼓勵評估未完成。');
      });
      if (push) await deliverDue(db, checkedAt, push.send, authDb);
    } catch {
      console.error('本輪提醒排程未完成，請確認資料庫遷移與 Supabase Auth 查詢權限。');
    } finally {
      running = false;
    }
  };
  globalThis.careproofPushTimer = setInterval(() => void tick(), 30_000);
  globalThis.careproofPushTimer.unref();
  void tick();
}

async function startDb(): Promise<Db> {
  // 兩個變數都沒設時，退回本機 PGlite 資料目錄，讓本機開發不必設定就能跑
  const env = process.env.DATABASE_URL || process.env.PGLITE_DIR
    ? process.env
    : { ...process.env, PGLITE_DIR: '.data/pglite' };
  console.log(env.DATABASE_URL ? '資料庫：PostgreSQL（DATABASE_URL）' : `資料庫：PGlite（${env.PGLITE_DIR}）`);

  // PGlite 建資料目錄不遞迴，先把目錄連同上層建好
  if (!env.DATABASE_URL && env.PGLITE_DIR) mkdirSync(env.PGLITE_DIR, { recursive: true });

  const db = await openDb(env);
  try {
    await migrate(db);
  } catch (error) {
    // 初始化失敗：把已開的資料庫關掉，下一個請求才能重試
    await db.close().catch(() => {});
    throw error;
  }
  closeOnShutdown(db);
  return db;
}

// 資料庫整個行程只開一次，所以只會註冊一次；不呼叫 process.exit，行程由 Next 自己結束
function closeOnShutdown(db: Db) {
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    clearInterval(globalThis.careproofPushTimer);
    db.close().catch((error: unknown) => console.error(error));
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

async function startApp(): Promise<App> {
  // Next 只讀 backend/ 底下的 env 檔；repo 根目錄的 .env.local 在這裡載入（已在環境裡的變數優先）
  loadLocalEnv();
  if (!process.env.SUPABASE_URL) {
    throw new Error('SUPABASE_URL 沒有設定：本機請設為 http://127.0.0.1:54321。');
  }
  // 結尾的斜線會讓 issuer 對不上，全部請求變成 401
  const supabaseUrl = process.env.SUPABASE_URL.replace(/\/+$/, '');
  // 用來向 Supabase 確認 token 的 session 還在（登出、停權、刪帳號立即失效）；不印出
  if (!process.env.SUPABASE_PUBLISHABLE_KEY) {
    throw new Error('SUPABASE_PUBLISHABLE_KEY 沒有設定：本機執行 npx supabase status 取得 Publishable key。');
  }
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;

  const db = await getDb();
  console.log(`登入：Supabase Auth（${supabaseUrl}）`);
  const authenticator = createSupabaseAuthenticator({ url: supabaseUrl, publishableKey });
  const push = phonePush();
  return createApp({ db, authenticator, push, pushAuthDb: getPushAuthDb(db) });
}

export function getApp(): Promise<App> {
  return once(appSlot, startApp);
}

export async function handleRequest(request: Request): Promise<Response> {
  let app: App;
  try {
    app = await getApp();
  } catch (error) {
    console.error('[host] 後端初始化失敗：' + (error instanceof Error ? error.message : String(error)));
    const body: ApiError = { error: '服務尚未就緒，請查看後端的啟動訊息。' };
    return Response.json(body, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  return app.handle(request);
}
