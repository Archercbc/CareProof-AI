import { expect, test, type Page, type Route } from '@playwright/test';
import type { RelationshipView } from '../shared/access.js';
import type { Reminder } from '../shared/reminders.js';
import { latestApiToken, mainNav, people, signIn, trackBearer } from './helpers';

const endpoint = '**/api/family/reminders';
const denied = { status: 403, json: { error: '目前沒有協助設定提醒的授權。' } };

async function openReminders(page: Page) {
  await signIn(page, 'family');
  await mainNav(page).getByRole('button', { name: '協助提醒' }).click();
  await expect(page.getByRole('heading', { name: '幫王奶奶設定提醒' })).toBeVisible();
  await expect(page.getByRole('button', { name: '新增吃藥時間' })).toBeVisible();
}

test('家屬能協助增改與移除，長輩先修改時也不會被覆蓋', async ({ page, browser, baseURL, request }) => {
  const elder = await browser.newPage({ baseURL });
  const seen = trackBearer(elder);
  await signIn(elder, 'elder');
  const headers = { Authorization: `Bearer ${latestApiToken(seen)}` };
  await elder.close();
  async function read() {
    const response = await request.get('/api/reminders', { headers });
    expect(response.ok()).toBe(true);
    return (await response.json()).reminders as Reminder[];
  }
  async function update(previous: Reminder[], reminders: Reminder[]) {
    const response = await request.post('/api/reminders', { headers, data: { previous, reminders } });
    expect(response.ok()).toBe(true);
  }

  const original = await read();
  const testTime = (item: Reminder) => item.kind === 'medication' && ['17:27', '17:37', '17:47'].includes(item.time);
  expect(original.some(testTime)).toBe(false);
  await openReminders(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const time = page.getByLabel('提醒時間', { exact: true });
  await expect(page.getByRole('button', { name: /手機通知/ })).toHaveCount(0);
  await expect(button('預覽提醒')).toHaveCount(0);
  try {
    await button('新增吃藥時間').click();
    await expect(page.getByRole('dialog')).toContainText(/藥袋或醫囑.*提醒不代表已經服藥/);
    await time.fill('17:27');
    await button('儲存').click();
    await expect(page.getByRole('status').filter({ hasText: '已同步' })).toBeVisible();
    await button('修改吃藥時間 17:27').click();
    await time.fill('17:37');
    await button('儲存').click();
    await expect(button('修改吃藥時間 17:37')).toBeVisible();
    const edited = await read();
    expect(edited.filter(testTime)).toEqual([{ kind: 'medication', time: '17:37' }]);

    // 家屬開啟編輯後，長輩先改了同一筆。舊畫面不能移除長輩的新設定。
    await button('修改吃藥時間 17:37').click();
    await update(edited, [...original, { kind: 'medication', time: '17:47' }]);
    await button('移除這個時間').click();
    await expect(page.getByRole('dialog').getByRole('alert')).toContainText('已更新');
    await button('取消').click();
    await button('修改吃藥時間 17:47').click();
    await button('移除這個時間').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(button('修改吃藥時間 17:47')).toHaveCount(0);
    expect(await read()).toEqual(original);
  } finally {
    const current = await read();
    if (current.some(testTime)) await update(current, current.filter((item) => !testTime(item)));
  }
});

test('儲存回應遲到時保留已讀到的新時間，並重新確認最新提醒', async ({ page }) => {
  await openReminders(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('新增吃藥時間').click();
  await page.getByLabel('提醒時間', { exact: true }).fill('17:27');
  const pending: Route[] = [];
  await page.route(endpoint, (route) => { pending.push(route); });
  await button('儲存').click();
  await expect.poll(() => pending[0]?.request().method()).toBe('POST');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => pending[1]?.request().method()).toBe('GET');
  await pending[1].fulfill({ json: { reminders: [{ kind: 'medication', time: '17:37' }] } });
  // 對話框還開著，確認背景清單已套用新時間，再送回舊的儲存結果。
  await expect(page.locator('button[aria-label="修改吃藥時間 17:37"]')).toBeVisible();
  await pending[0].fulfill({ json: { reminders: pending[0].request().postDataJSON().reminders } });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(button('修改吃藥時間 17:37')).toBeVisible();
  await expect(button('修改吃藥時間 17:27')).toHaveCount(0);
  await expect.poll(() => pending[2]?.request().method()).toBe('GET');
  await pending[2].fulfill({ json: { reminders: [{ kind: 'medication', time: '17:47' }] } });
  await expect(button('修改吃藥時間 17:47')).toBeVisible();
});

test('照護團隊已移除協助權限時，立即關閉編輯，重新讀取可取得新授權', async ({ page }) => {
  await openReminders(page);
  await page.getByRole('button', { name: '新增吃藥時間' }).click();
  const teamPath = '**/api/relationships';
  await page.route(teamPath, async (route) => {
    const response = await route.fetch();
    const team: RelationshipView = await response.json();
    for (const link of team.links) link.scopes = link.scopes.filter((scope) => scope !== 'reminder-manage');
    await route.fulfill({ response, json: team });
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(/照護團隊.*協助設定提醒/)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /修改.*時間|新增.*時間/ })).toHaveCount(0);
  await page.unroute(teamPath);
  await Promise.all([
    page.waitForResponse(teamPath),
    page.getByRole('button', { name: '重新讀取' }).click(),
  ]);
  await expect(page.getByRole('button', { name: '新增吃藥時間' })).toBeVisible();
});

for (const method of ['GET', 'POST']) {
  test(`編輯中${method === 'GET' ? '重讀' : '儲存'}被拒時，清掉提醒、保留其他頁面並可重試`, async ({ page }) => {
    await openReminders(page);
    await page.getByRole('button', { name: '新增吃藥時間' }).click();
    await page.getByLabel('提醒時間', { exact: true }).fill('17:27');
    await page.route(endpoint, (route) => route.fulfill(denied));
    if (method === 'GET') await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    else await page.getByRole('button', { name: '儲存', exact: true }).click();

    await expect(page.getByText(/照護團隊.*協助設定提醒/)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /修改.*時間|新增.*時間/ })).toHaveCount(0);
    await mainNav(page).getByRole('button', { name: people.family.home }).click();
    await expect(page.getByRole('heading', { name: /王奶奶這週/ })).toBeVisible();
    await mainNav(page).getByRole('button', { name: '協助提醒' }).click();
    await expect(page.getByText(/照護團隊.*協助設定提醒/)).toBeVisible();
    await page.unroute(endpoint);
    await page.getByRole('button', { name: '重新讀取' }).click();
    await expect(page.getByRole('button', { name: '新增吃藥時間' })).toBeVisible();
  });
}
