import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';
import { appOrigin, appPort } from './e2e/helpers';

// 公開金鑰與網址由 npm run db:env 寫在 .env.local；存在才載入
if (existsSync('.env.local')) process.loadEnvFile('.env.local');

export default defineConfig({
  testDir: 'e2e',
  // 案例共用同一個個案的資料，不平行
  workers: 1,
  fullyParallel: false,
  use: { baseURL: appOrigin, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npm run build && npx next start backend -H 127.0.0.1 -p ${appPort}`,
    url: `${appOrigin}/api/health`,
    // 一律自己啟動；埠被佔用時直接失敗
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
