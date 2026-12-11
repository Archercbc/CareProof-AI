import { expect, test } from '@playwright/test';
import { mainNav, openCase, signIn } from './helpers';

test('家屬：近況、週報和 Agent 顯示相同運動統計', async ({ page }) => {
  await signIn(page, 'family');
  const main = page.getByRole('main');
  const nav = mainNav(page);
  const facts = main.locator('.big-facts');

  await expect(main.getByRole('heading', { name: /王奶奶這週\s*動了 4 次/ })).toBeVisible();
  await expect(facts.getByText('本週運動分鐘').locator('..')).toContainText('64');
  await expect(facts.getByText('達到場次目標').locator('..')).toContainText('3次');
  await expect(facts.getByText('提早停止').locator('..')).toContainText('1次');

  await nav.getByRole('button', { name: '本週報告' }).click();
  await expect(main.getByRole('heading', { name: '王奶奶這一週' })).toBeVisible();
  const weekly = main.locator('.family-report__facts');
  await expect(weekly).toContainText('4 次');
  await expect(weekly).toContainText('64 分鐘');
  await expect(main.getByText(/達到場次目標 3 次，提早停止 1 次/)).toBeVisible();

  await nav.getByRole('button', { name: '家屬 Agent' }).click();
  await expect(main.getByRole('heading', { name: '先看需要留意的事' })).toBeVisible();
  await expect(main.getByText(/共 64 分鐘/)).toHaveCount(0);
  await main.getByRole('button', { name: '本週運動了幾次？' }).click();
  const conversation = main.getByRole('list', { name: '對話' });
  await expect(conversation).toContainText(/運動 4 次.*共 64 分鐘/);
  await expect(conversation).toContainText('達到場次目標 3 次，提早停止 1 次');
});

test('教練：切換個案後以新個案的場次回答', async ({ page }) => {
  await signIn(page, 'coach');
  const main = page.getByRole('main');
  const nav = mainNav(page);
  const conversation = main.getByRole('list', { name: '對話' });
  const question = main.getByRole('textbox', { name: '想說的話' });

  await openCase(page, '王奶奶');
  await nav.getByRole('button', { name: '教練 Agent' }).click();
  await question.fill('這次為什麼停？');
  await question.press('Enter');
  await expect(conversation).toContainText(/王奶奶.*TSX-012/);
  await main.getByRole('button', { name: '查看場次分析' }).click();
  await expect(main.getByRole('heading', { name: '場次分析', exact: true })).toBeVisible();

  await nav.getByRole('button', { name: '服務個案' }).click();
  await openCase(page, '李爺爺');
  await nav.getByRole('button', { name: '教練 Agent' }).click();
  await expect(conversation.getByRole('listitem')).toHaveCount(0);
  await question.fill('這次為什麼停？');
  await question.press('Enter');
  await expect(conversation).toContainText(/李爺爺.*TSX-301/);
  await expect(conversation).not.toContainText(/王奶奶|TSX-012/);
});
