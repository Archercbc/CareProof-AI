import { expect, test } from '@playwright/test';
import type { DemoSnapshot } from '../shared/demo.js';
import { mainNav, openCase, signIn } from './helpers';

test('同一天先登下午再補登早上，最近運動、缺測與週報都以實際時間排序', async ({ page }) => {
  await page.route('**/api/demo', async (route) => {
    const data = await (await route.fetch()).json() as DemoSnapshot;
    const base = data.sessions.find(({ id }) => id === data.scenarioSessionId)!;
    const date = '2026-12-08';
    data.sessions.unshift(
      { ...base, id: 'am', date, time: '07:15', durationMinutes: 13, gap: null, missingMinutes: 0 },
      { ...base, id: 'pm', date, time: '16:15', durationMinutes: 38, missingMinutes: 38 },
    );
    data.scenarioSessionId = 'am';
    data.familyReportThrough = date;
    await route.fulfill({ json: data });
  });
  await signIn(page, 'family');
  await expect(page.locator('.family-hero__sub')).toContainText(/最近一次是.*38 分鐘/);
  await expect(page.getByText(/這場 38 分鐘沒收到心跳/)).toBeVisible();
  await Promise.all([
    page.waitForResponse('**/api/demo'),
    mainNav(page).getByRole('button', { name: '本週報告' }).click(),
  ]);
  await expect(page.locator('.family-report__facts')).toContainText('51 分鐘');
  await expect(page.locator('.family-report__activity li').first()).toContainText('16:15');
});

test('教練查看跨期紀錄時，計畫前的週次保留運動量且不套用目前目標', async ({ page }) => {
  await signIn(page, 'coach');
  await openCase(page, '王奶奶');
  await mainNav(page).getByRole('button', { name: '趨勢與負荷' }).click();
  const columns = page.locator('.dose-chart__col');
  const old = columns.filter({ hasText: '10/19' });
  await expect(old).toContainText('4 次・53 分');
  await expect(old).toContainText('計畫前');
  await expect(old.locator('.dose-chart__target')).toHaveCount(0);
  await expect(columns.filter({ hasText: '11/02' })).toContainText('4 / 4 次');
});

test('家屬回看歷史週報，數字、場次和 Agent 資料說明會一起切換', async ({ page }) => {
  await signIn(page, 'family');
  await mainNav(page).getByRole('button', { name: '本週報告' }).click();
  const picker = page.getByRole('combobox', { name: '選擇週報' });
  const current = await picker.inputValue();
  await picker.selectOption('2026-10-19');
  const facts = page.locator('.family-report__facts');
  await expect(facts).toContainText('4 次');
  await expect(facts).toContainText('53 分鐘');
  await expect(page.getByText(/心跳共缺測 3 分鐘/)).toBeVisible();
  await expect(page.getByText(/TSX-H006/)).toBeVisible();
  await expect(page.getByText(/TSX-012/)).toHaveCount(0);
  await page.getByText('資料說明與計算方式').click();
  await expect(page.getByText(/每筆運動紀錄算一次/)).toBeVisible();
  await picker.selectOption('2026-11-09');
  await expect(facts).toContainText('76 分鐘');
  await expect(page.getByText(/TSX-H006/)).toHaveCount(0);
  await page.getByRole('button', { name: '回到本週' }).click();
  await expect(picker).toHaveValue(current);
});

test('王奶奶能單獨關閉及恢復家屬協助提醒，不影響週報分享', async ({ page, browser, baseURL }) => {
  const elder = await browser.newPage({ baseURL });
  await signIn(elder, 'elder');
  await mainNav(elder).getByRole('button', { name: '照護團隊' }).click();
  const permission = elder.getByRole('checkbox', { name: /協助設定提醒/ });
  await expect(permission).toBeChecked();
  await signIn(page, 'family');
  const reminders = mainNav(page).getByRole('button', { name: '協助提醒' });
  try {
    await permission.click();
    await expect(permission).not.toBeChecked();
    await expect(elder.getByRole('status').filter({ hasText: /已關閉.*提醒設定權限/ })).toBeVisible();
    await reminders.click();
    await expect(page.getByRole('heading', { name: '需要長輩同意' })).toBeVisible();
    await expect(page.getByRole('button', { name: '新增喝水時間' })).toHaveCount(0);
    await mainNav(page).getByRole('button', { name: '本週報告' }).click();
    await expect(page.getByRole('combobox', { name: '選擇週報' })).toBeVisible();
  } finally {
    if (!await permission.isChecked()) {
      await permission.click();
      await expect(permission).toBeChecked();
      await expect(elder.getByRole('status').filter({ hasText: /已允許.*協助設定提醒/ })).toBeVisible();
    }
    await elder.close();
  }
  await reminders.click();
  await expect(page.getByRole('button', { name: '新增喝水時間' })).toBeVisible();
});
