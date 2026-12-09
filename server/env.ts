import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** 載入 <root>/.env.local；已經在環境裡的變數優先，不覆蓋。回傳有沒有載入。 */
export function loadLocalEnv(root = process.cwd()): boolean {
  const file = join(root, '.env.local');
  if (!existsSync(file)) return false;
  process.loadEnvFile(file);
  return true;
}
