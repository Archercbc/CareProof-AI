import { expect, test, type Route } from '@playwright/test';
import { caseList, expectWorkspace, mainNav, openCase, signIn } from './helpers';

const denied = { status: 403, json: { error: '目前沒有這位長輩的有效分享授權。' } };

test('初次選案時明細已回傳，但照護關係回 403，立即回名單且無法匯出', async ({ page }) => {
  await signIn(page, 'care');
  const snapshot = page.waitForResponse('**/api/demo?caseId=CP-003');
  await page.route('**/api/relationships?caseId=CP-003', async (route) => {
    await (await snapshot).finished();
    await route.fulfill(denied);
  });
  await caseList(page).getByRole('button', { name: /林阿姨/ }).click();
  expect((await snapshot).status()).toBe(200);

  await expect(page.getByRole('status').filter({ hasText: denied.json.error })).toBeVisible();
  await expectWorkspace(page, 'care');
  await expect(mainNav(page).getByRole('button', { name: '服務紀錄' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /匯出 Excel/ })).toHaveCount(0);
});

test('同案連續更新，較早的請求收到撤權時不等其他回應就退出', async ({ page }) => {
  await signIn(page, 'care');
  await openCase(page, '陳伯伯');
  await Promise.all([
    page.waitForResponse('**/api/relationships?caseId=CP-002'),
    mainNav(page).getByRole('button', { name: '服務紀錄' }).click(),
  ]);
  const download = page.getByRole('button', { name: /匯出 Excel/ });
  await expect(download).toBeVisible();
  const checks: Route[] = [];
  await page.route('**/api/demo?caseId=CP-002', () => { /* 保持明細請求未完成 */ });
  await page.route('**/api/relationships?caseId=CP-002', (route) => { checks.push(route); });
  for (const count of [1, 2]) {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => checks.length).toBe(count);
  }
  await checks[0].fulfill(denied);
  await expectWorkspace(page, 'care');
  await expect(download).toHaveCount(0);
});

test('切案後舊案查驗才回 403，不重載舊案也不關閉新案', async ({ page }) => {
  await signIn(page, 'medical');
  await openCase(page, '林阿姨');
  await mainNav(page).getByRole('button', { name: '來源與版本' }).click();
  let verification!: Route;
  await page.route('**/api/verify?caseId=CP-003', (route) => { verification = route; });
  await page.getByRole('button', { name: /查驗所選版本/ }).click();
  await expect.poll(() => verification?.request().method()).toBe('POST');

  await mainNav(page).getByRole('button', { name: '服務個案' }).click();
  await openCase(page, '李爺爺');
  const oldRequests: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.searchParams.get('caseId') === 'CP-003') oldRequests.push(url.pathname);
  });

  // 等用戶端讀完 403 並執行錯誤處理後，再從新案發起一次重新整理。
  await page.evaluate(() => {
    const read = Response.prototype.json;
    Response.prototype.json = async function () {
      const body = await read.call(this);
      if (this.status === 403 && this.url.endsWith('/api/verify?caseId=CP-003')) {
        Response.prototype.json = read;
        requestAnimationFrame(() => { document.body.dataset.verifyDenied = 'true'; });
      }
      return body;
    };
  });
  await verification.fulfill(denied);
  await expect(page.locator('body')).toHaveAttribute('data-verify-denied', 'true');
  const refreshed = page.waitForResponse('**/api/demo?caseId=CP-004');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect((await refreshed).status()).toBe(200);
  await expect(page.locator('.case-banner')).toContainText('李爺爺・CP-004');
  await expect(page.locator('.sidebar__case')).toContainText('CP-004');
  expect(oldRequests).toEqual([]);
});
