import { expect, test } from '@playwright/test';
import { mainNav, signIn } from './helpers';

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
