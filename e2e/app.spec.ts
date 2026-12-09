import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Request, type Response } from '@playwright/test';
import { demoPasswords } from '../web/demoAccounts';
import {
  expectWorkspace, isAppApi, isSupabaseAuth, latestApiToken, loginHeading, mainNav, openSignIn,
  people, roleList, signIn, signOut, submitCredentials, supabasePublic, trackBearer,
} from './helpers';

// 必須經由 npm run test:e2e 執行（會先重設本機資料庫）；案例共用同一個個案的資料，順序有意義。
// 每個案例各自登入；居服員登錄場次、醫療人員接受邀請的結果會留在共用的個案資料裡。
test.describe.configure({ mode: 'serial' });

// 切換角色案例在頁面裡掛的觀察用欄位
declare global {
  interface Window {
    curtainGap: boolean;
    demoCalls: { authorization: string; sidebar: string }[];
    focusTimer: number;
  }
}

for (const role of roleList) {
  test(`${people[role].label}：從登入頁選帳號登入，看到自己的工作台，再登出`, async ({ page }) => {
    await openSignIn(page);
    await page.getByText('查詢帳號名稱').click();
    await page.getByRole('button', { name: new RegExp(`${people[role].label}\\s*${role}`) }).click();
    await page.getByRole('button', { name: '登入', exact: true }).click();
    await expectWorkspace(page, role);
    await signOut(page);
  });
}

test('密碼錯誤：顯示錯誤並留在登入頁', async ({ page }) => {
  await openSignIn(page);
  await submitCredentials(page, 'care', 'definitely-not-the-password');
  await expect(page.getByText('帳號或密碼不正確。')).toBeVisible();
  await expect(loginHeading(page)).toBeVisible();
});

test('重新整理後維持登入', async ({ page }) => {
  await signIn(page, 'family');
  await page.reload();
  await expectWorkspace(page, 'family');
});

test('未登入直接打 /api/demo 回 401', async ({ request }) => {
  const response = await request.get('/api/demo');
  expect(response.status()).toBe(401);
});

test('登出後，舊的 access token 立刻失效', async ({ page, request }) => {
  const seen = trackBearer(page);
  await signIn(page, 'elder');
  const token = latestApiToken(seen);
  const before = await request.get('/api/demo', { headers: { Authorization: `Bearer ${token}` } });
  expect(before.status()).toBe(200);
  await signOut(page);
  const after = await request.get('/api/demo', { headers: { Authorization: `Bearer ${token}` } });
  expect(after.status()).toBe(401);
});

test('在別處被登出：下一個操作回到登入頁並說明登入已失效', async ({ page, request }) => {
  const seen = trackBearer(page);
  await signIn(page, 'family');
  const token = latestApiToken(seen);
  const { url, key } = supabasePublic();
  const logout = await request.post(`${url}/auth/v1/logout?scope=local`, {
    headers: { apikey: key, Authorization: `Bearer ${token}` },
  });
  expect(logout.ok()).toBe(true);
  await mainNav(page).getByRole('button', { name: '本週報告', exact: true }).click();
  await expect(loginHeading(page)).toBeVisible();
  await expect(page.getByText('登入已失效，請重新登入。')).toBeVisible();
});

test('居服員登錄的場次：重新整理後還在，教練登入也看得到', async ({ page }) => {
  await signIn(page, 'care');
  await mainNav(page).getByRole('button', { name: '服務紀錄', exact: true }).click();
  await page.getByRole('button', { name: '登錄這一場', exact: true }).click();
  await expect(page.getByText('已登錄這一場，下方服務表與其他角色的場次清單會看得到。')).toBeVisible();

  await page.reload();
  await expectWorkspace(page, 'care');
  await mainNav(page).getByRole('button', { name: '服務紀錄', exact: true }).click();
  await expect(page.getByRole('cell', { name: '2026-12-08', exact: true })).toBeVisible();
  await signOut(page);

  await openSignIn(page);
  await submitCredentials(page, 'coach', demoPasswords.coach);
  await expectWorkspace(page, 'coach');
  await expect(page.getByRole('button', { name: /12\/08/ })).toBeVisible();
});

test('展示模式：用側欄從長輩切換到居服員', async ({ page }) => {
  // 每個 token 對應的帳號取自同一輪 /api/auth/session 的回應；/api/demo 的請求只能用已確認身份的 token，
  // 而且切換之後不會再出現長輩的 token
  const owners = new Map<string, string>();
  const demoTokens: string[] = [];
  let lastDemo: Response | undefined;
  const bearerOf = (request: Request) => request.headers()['authorization']?.slice('Bearer '.length) ?? '';
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/demo') demoTokens.push(bearerOf(request));
  });
  page.on('response', async (response) => {
    const path = new URL(response.url()).pathname;
    if (path === '/api/demo') lastDemo = response;
    if (path !== '/api/auth/session' || !response.ok()) return;
    const body: { account: { username: string } | null } = await response.json();
    if (body.account) owners.set(bearerOf(response.request()), body.account.username);
  });
  await signIn(page, 'elder');
  // 頁面內的觀察：(1) 從點擊切換按鈕起到新工作台就緒之前，暖簾不能不在（點擊前長輩工作台的重繪不算）；
  // (2) 每個 /api/demo 請求記下帶的 token 與當下側欄的文字；切換期間用密集的 focus 事件逼舊工作台（若還在）重新載入
  await page.evaluate(() => {
    window.curtainGap = false;
    window.demoCalls = [];
    const sidebarText = () => document.querySelector('.sidebar__account')?.textContent ?? '';
    let clicked = false;
    document.addEventListener('click', () => { clicked = true; }, { capture: true, once: true });
    new MutationObserver(() => {
      if (clicked && !document.querySelector('.curtain') && !sidebarText().includes('林怡君')) window.curtainGap = true;
    }).observe(document.body, { childList: true, subtree: true });
    const original = window.fetch;
    window.fetch = (input, init) => {
      if (typeof input === 'string' && input === '/api/demo') {
        window.demoCalls.push({ authorization: new Headers(init?.headers).get('authorization') ?? '', sidebar: sidebarText() });
      }
      return original.call(window, input, init);
    };
    window.focusTimer = window.setInterval(() => window.dispatchEvent(new Event('focus')), 20);
  });
  const session = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/auth/session');
  await page.getByRole('region', { name: '展示模式・切換角色' }).getByRole('button', { name: '居服員' }).click();
  const body: { account: { username: string } | null } = await (await session).json();
  expect(body.account?.username).toBe('care');
  await expectWorkspace(page, 'care');
  await page.evaluate(() => window.clearInterval(window.focusTimer));
  expect(await page.evaluate(() => window.curtainGap)).toBe(false);

  await expect.poll(() => demoTokens.every((token) => owners.has(token))).toBe(true);
  const users = demoTokens.map((token) => owners.get(token));
  expect(users.at(-1)).toBe('care');
  // 長輩的請求都在前面，換成居服員之後不會再出現
  expect(users.indexOf('care')).toBeGreaterThan(users.lastIndexOf('elder'));
  expect(lastDemo?.status()).toBe(200);

  // 帶居服員 token 的 /api/demo 請求，發出當下側欄都不能還是長輩的工作台
  const calls = await page.evaluate(() => window.demoCalls);
  const careCalls = calls.filter((call) => owners.get(call.authorization.slice('Bearer '.length)) === 'care');
  expect(careCalls.length).toBeGreaterThan(0);
  expect(careCalls.filter((call) => call.sidebar.includes('王奶奶'))).toEqual([]);
});

test('access token 只送給同源的 /api 與 Supabase 的 /auth/v1', async ({ page }) => {
  const seen = trackBearer(page);
  await signIn(page, 'care');
  await mainNav(page).getByRole('button', { name: '安全事件', exact: true }).click();
  await signOut(page);
  expect(seen.some(isAppApi)).toBe(true);
  const elsewhere = seen.filter((item) => !isAppApi(item) && !isSupabaseAuth(item)).map(({ url }) => new URL(url).origin + new URL(url).pathname);
  expect(elsewhere).toEqual([]);
});

test('醫療人員：長輩邀請、醫療人員用邀請碼接受後看得到個案', async ({ page }) => {
  await signIn(page, 'elder');
  await mainNav(page).getByRole('button', { name: '照護團隊', exact: true }).click();
  await page.getByLabel('邀請對象').selectOption('medical');
  await page.getByRole('button', { name: '建立邀請碼' }).click();
  const output = page.locator('output[aria-label="邀請碼"]');
  await expect(output).toBeVisible();
  const code = (await output.textContent())?.trim() ?? '';
  expect(code).not.toBe('');
  await signOut(page);

  await signIn(page, 'medical');
  await mainNav(page).getByRole('button', { name: '照護團隊', exact: true }).click();
  await page.getByPlaceholder('輸入邀請碼').fill(code);
  await page.getByRole('button', { name: '接受邀請' }).click();
  await expect(page.getByText('已加入照護團隊。')).toBeVisible();
  await expect(page.locator('.sidebar__case')).toContainText('CP-001');
});

// 不讓 expect 把整個檔案內容或金鑰印進報告，所以只斷言布林值
test('建置產物裡沒有 secret key', () => {
  const assets = fileURLToPath(new URL('../backend/public/assets', import.meta.url));
  const files = readdirSync(assets, { withFileTypes: true }).filter((entry) => entry.isFile());
  expect(files.length).toBeGreaterThan(0);
  const secret = process.env.SUPABASE_SECRET_KEY;
  for (const file of files) {
    const text = readFileSync(join(assets, file.name), 'utf8');
    // supabase-js 自己的程式碼含 "sb_secret_" 前綴判斷，所以找的是前綴後面接著金鑰本體的字串
    expect(/sb_secret_[A-Za-z0-9_-]{16,}/.test(text), `${file.name} 含像 secret key 的字串`).toBe(false);
    if (secret) expect(text.includes(secret), `${file.name} 含 SUPABASE_SECRET_KEY 的值`).toBe(false);
  }
});
