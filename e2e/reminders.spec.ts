import { expect, test } from '@playwright/test';
import { mainNav, signIn } from './helpers';

test('長輩能設定每日提醒、從聊天查詢時間，並從通知回到設定頁', async ({ page }) => {
  // 避開每天整點和本案例半點的提醒，避免實際提醒遮住預覽按鈕。
  const now = new Date();
  if (now.getUTCMinutes() % 30 === 0) now.setUTCMinutes(now.getUTCMinutes() - 1);
  await page.clock.setFixedTime(now);
  await signIn(page, 'elder');
  await mainNav(page).getByRole('button', { name: '我的提醒' }).click();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('新增吃藥時間').click();
  const time = page.getByLabel('提醒時間', { exact: true });
  await expect(time).toHaveValue('');
  await time.fill('17:30');
  await button('儲存').click();
  await expect(button('修改吃藥時間 17:30')).toBeVisible();
  await mainNav(page).getByRole('button', { name: '照護小幫手' }).click();
  await page.getByRole('main').getByRole('button', { name: '我的提醒', exact: true }).click();
  await expect(page.getByRole('log')).toContainText('17:30 吃藥');
  await button('查看我的提醒').click();
  await expect(page.getByRole('heading', { name: '我的提醒' })).toBeVisible();
  await page.reload();
  await expect(mainNav(page).getByRole('button', { name: '我的提醒' })).toBeVisible();
  await page.goto('/#reminders');
  await expect(page.getByRole('heading', { name: '我的提醒' })).toBeVisible();
  await button('修改吃藥時間 17:30').click();
  await button('移除這個時間').click();
  await expect(button('修改吃藥時間 17:30')).toHaveCount(0);
  await button('預覽提醒').click();
  await expect(page.getByRole('alert')).toContainText('預覽');
  await button('我知道了').click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
