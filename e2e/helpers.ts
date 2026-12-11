import { expect, type Page } from '@playwright/test';
import type { Role } from '../shared/demo.js';
import { demoPasswords } from '../web/demoAccounts';

// E2E 專用埠：自己建置、自己啟動，不和開發或正式執行的伺服器共用
export const appPort = 4273;
export const appOrigin = `http://127.0.0.1:${appPort}`;

// 姓名來自 server/access.ts 的 demoProfiles；home 是該角色側邊欄的第一個頁面（web/pages.ts）
export const people: Record<Role, { name: string; label: string; home: string }> = {
  elder: { name: '王奶奶', label: '長輩', home: '今天的運動' },
  family: { name: '王雅君', label: '家屬', home: '家人近況' },
  care: { name: '林怡君', label: '居服員', home: '照護工作台' },
  coach: { name: '陳信宇', label: '運動教練', home: '場次分析' },
  medical: { name: '周映彤', label: '醫療人員', home: '臨床摘要' },
};

export const roleList = Object.keys(people) as Role[];

export const loginHeading = (page: Page) => page.getByRole('heading', { name: '登入 CareProof' });
export const mainNav = (page: Page) => page.getByRole('navigation', { name: '主要導覽' });

export async function openSignIn(page: Page) {
  await page.goto('/');
  await expect(loginHeading(page)).toBeVisible();
}

export async function submitCredentials(page: Page, username: string, password: string) {
  await page.getByPlaceholder('輸入您的帳號').fill(username);
  await page.getByPlaceholder('輸入密碼').fill(password);
  await page.getByRole('button', { name: '登入', exact: true }).click();
}

export const caseList = (page: Page) => page.getByRole('list', { name: '已授權的長輩' });
export const assignedCases = {
  care: ['王奶奶', '陳伯伯', '林阿姨'],
  coach: ['王奶奶', '陳伯伯', '李爺爺'],
  medical: ['林阿姨', '李爺爺'],
};

export async function expectAssignedCases(page: Page, names: string[]) {
  await expect.poll(async () => (await caseList(page).locator('strong').allTextContents()).sort())
    .toEqual([...names].sort());
}

// 專業帳號先載入已授權名單，選案前側欄不應顯示任何個案資料。
export async function expectWorkspace(page: Page, role: Role) {
  const { name, label, home } = people[role];
  const account = page.locator('.sidebar__account');
  await expect(account).toContainText(name);
  await expect(account).toContainText(label);
  if (role === 'care' || role === 'coach' || role === 'medical') {
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: '服務個案', exact: true })).toBeVisible();
    await expectAssignedCases(page, assignedCases[role]);
    await expect(main.getByText('輸入照護邀請碼', { exact: true })).toBeVisible();
    await expect(page.locator('.sidebar__case')).toHaveCount(0);
    return;
  }
  await expect(mainNav(page).getByRole('button', { name: home, exact: true })).toBeVisible();
  await expect(page.locator('.sidebar__case')).toContainText('CP-001');
}

export async function openCase(page: Page, name: string) {
  await caseList(page).getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.locator('.sidebar__case')).toContainText(name);
}

export async function signIn(page: Page, role: Role) {
  await openSignIn(page);
  await submitCredentials(page, role, demoPasswords[role]);
  await expectWorkspace(page, role);
}

export async function signOut(page: Page) {
  await page.getByRole('button', { name: '登出', exact: true }).click();
  await expect(loginHeading(page)).toBeVisible();
}

// 公開金鑰與網址來自 playwright.config.ts 載入的 .env.local；沒有就是還沒執行 npm run db:env
export function supabasePublic() {
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error('缺少 VITE_SUPABASE_URL 或 VITE_SUPABASE_PUBLISHABLE_KEY，請先執行 npm run db:env。');
  return { url, key };
}

type Bearer = { url: string; token: string };

// 記下頁面送出的所有帶 Authorization: Bearer 的請求
export function trackBearer(page: Page) {
  const seen: Bearer[] = [];
  page.on('request', (request) => {
    const header = request.headers()['authorization'];
    if (header?.startsWith('Bearer ')) seen.push({ url: request.url(), token: header.slice('Bearer '.length) });
  });
  return seen;
}

export const isAppApi = ({ url }: Bearer) => {
  const target = new URL(url);
  return target.origin === appOrigin && target.pathname.startsWith('/api/');
};

export const isSupabaseAuth = ({ url }: Bearer) => {
  const target = new URL(url);
  return target.origin === new URL(supabasePublic().url).origin && target.pathname.startsWith('/auth/v1/');
};

// 頁面送給 /api 的最新一個 access token
export function latestApiToken(seen: Bearer[]) {
  const token = seen.filter(isAppApi).at(-1)?.token;
  if (!token) throw new Error('頁面沒有送出帶 token 的 /api 請求。');
  return token;
}
