import { expect, test } from '@playwright/test';
import { mainNav, openCase, signIn } from './helpers';

test('家屬置頂重點依選擇順序顯示，重新整理後仍可查看與重設', async ({ page }) => {
  await signIn(page, 'family');
  const agent = mainNav(page).getByRole('button', { name: '家屬 Agent' });
  await agent.click();
  const focus = page.getByRole('region', { name: '我想先看的資訊' });
  await expect(page.locator('main h2').filter({ hasText: /先看需要留意的事|我想先看的資訊/ })).toHaveText(['先看需要留意的事', '我想先看的資訊']);
  const cards = focus.getByRole('list', { name: '已置頂的重點' });
  await expect(cards).toHaveCount(0);
  await focus.getByRole('button', { name: '選擇重點' }).click();
  await focus.getByRole('button', { name: '本週運動', exact: true }).click();
  await focus.getByRole('button', { name: '最近運動', exact: true }).click();
  const order = focus.getByRole('list', { name: '顯示順序' });
  await expect(order.getByRole('listitem').first()).toContainText('本週運動');
  await order.getByRole('button', { name: '最近運動往前' }).press('Enter');
  await expect(order.getByRole('listitem').first()).toContainText('最近運動');
  await focus.getByRole('button', { name: '儲存重點' }).click();
  await expect(cards.getByRole('heading')).toHaveText(['最近運動', '本週運動']);
  await expect(cards).toContainText(/共 \d+ 分鐘/);

  await page.reload();
  await agent.click();
  await expect(cards.getByRole('heading')).toHaveText(['最近運動', '本週運動']);
  await focus.getByRole('button', { name: '選擇重點' }).click();
  await focus.getByRole('button', { name: '恢復預設' }).click();
  await expect(cards).toHaveCount(0);
  await expect(focus.getByRole('status')).toContainText('已恢復預設');
});

test('置頂注意事項與照護摘要一致，工作台可直接前往交班報告', async ({ page }) => {
  await signIn(page, 'care');
  await openCase(page, '許爺爺');
  await page.getByRole('button', { name: '撰寫或查看交班報告' }).click();
  await expect(page.locator('#care-handoff-report')).toBeFocused();

  const focus = page.getByRole('region', { name: '我的 Agent 重點' });
  await focus.getByRole('button', { name: '選擇重點' }).click();
  await focus.getByRole('button', { name: '注意事項', exact: true }).click();
  await focus.getByRole('button', { name: '儲存重點' }).click();
  await expect(focus.getByRole('list', { name: '已置頂的重點' })).toContainText('長輩自述不適後中止');
  await expect(page.locator('#care-attention')).toContainText('長輩自述不適後中止');
});
