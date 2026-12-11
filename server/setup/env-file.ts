import { randomBytes } from 'node:crypto';
import { chmodSync, renameSync, rmSync, writeFileSync } from 'node:fs';

/** 解析 `supabase status -o env` 的輸出（.env 檔也一樣）：只收 KEY="value" 形式的行，其他雜訊略過，值的外層引號去掉。 */
export function parseStatus(output: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (!match) continue;
    values.set(match[1], match[2].replace(/^(["'])(.*)\1$/, '$2'));
  }
  return values;
}

/**
 * 寫 .env.local：先寫到同目錄、檔名帶隨機字串的暫存檔（權限 600，wx 建立：已存在就失敗，不跟隨預先放好的 symlink），
 * 再改名蓋過去，所以既有檔案的權限不會被沿用，目標若是 symlink 也只是被取代；失敗時不留暫存檔。
 */
export function writeEnvFile(file: string, content: string): void {
  const temp = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, content, { mode: 0o600, flag: 'wx' });
    chmodSync(temp, 0o600);
    renameSync(temp, file);
  } catch (error) {
    // 暫存檔是別人先放好的（EEXIST）就不是我們的，不刪
    if (!(error instanceof Error && Reflect.get(error, 'code') === 'EEXIST')) rmSync(temp, { force: true });
    throw error;
  }
}

/** supabase status 失敗時的錯誤訊息；只附 stderr（status 失敗時不會印金鑰），成功的 stdout 絕不附。 */
export function statusFailureMessage(stderr: unknown): string {
  const detail = typeof stderr === 'string' ? stderr.trim().slice(0, 500) : '';
  return '讀不到本機 Supabase 的狀態：請先執行 npm run db:start。' + (detail ? `（${detail}）` : '');
}

// .env.local 的鍵 ↔ supabase status 的鍵
const envKeys = [
  ['SUPABASE_URL', 'API_URL'],
  ['SUPABASE_PUBLISHABLE_KEY', 'PUBLISHABLE_KEY'],
  ['SUPABASE_SECRET_KEY', 'SECRET_KEY'],
  ['DATABASE_URL', 'DB_URL'],
  ['PUSH_AUTH_DATABASE_URL', 'DB_URL'],
] as const;

/**
 * 比對既有 .env.local 與目前 supabase status 的值，回傳不一致的 .env.local 鍵名（不含值）。
 * DATABASE_URL 檔案裡沒有（PGlite 模式）就不比。
 */
export function envFileMismatches(fileContent: string, statusOutput: string): string[] {
  const file = parseStatus(fileContent);
  const status = parseStatus(statusOutput);
  return envKeys
    .filter(([fileKey, statusKey]) => (statusKey !== 'DB_URL' || file.get(fileKey)) && file.get(fileKey) !== status.get(statusKey))
    .map(([fileKey]) => fileKey);
}

/** 產生 .env.local 的內容。VITE_ 開頭的行會送進瀏覽器，所以絕不放 secret key。 */
export function renderEnvFile(statusOutput: string, { pglite }: { pglite: boolean }): string {
  const status = parseStatus(statusOutput);
  const required = pglite ? ['API_URL', 'PUBLISHABLE_KEY', 'SECRET_KEY'] : ['API_URL', 'DB_URL', 'PUBLISHABLE_KEY', 'SECRET_KEY'];
  const missing = required.filter((key) => !status.get(key));
  if (missing.length > 0) throw new Error(`supabase status 的輸出缺少：${missing.join('、')}`);
  const get = (key: string) => status.get(key) ?? '';

  return [
    '# 由 npm run db:env 產生；含 secret key，不可提交。',
    pglite ? 'PGLITE_DIR=.data/pglite' : `DATABASE_URL=${get('DB_URL')}`,
    ...(pglite && get('DB_URL') ? [`PUSH_AUTH_DATABASE_URL=${get('DB_URL')}`] : []),
    `SUPABASE_URL=${get('API_URL')}`,
    `SUPABASE_PUBLISHABLE_KEY=${get('PUBLISHABLE_KEY')}`,
    `SUPABASE_SECRET_KEY=${get('SECRET_KEY')}`,
    `VITE_SUPABASE_URL=${get('API_URL')}`,
    `VITE_SUPABASE_PUBLISHABLE_KEY=${get('PUBLISHABLE_KEY')}`,
    '',
  ].join('\n');
}
