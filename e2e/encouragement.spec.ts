import { expect, test } from '@playwright/test';
import type { EncouragementView } from '../shared/encouragement.js';
import { mainNav, openCase, signIn } from './helpers';

test('教練可依個案設定門檻，自動鼓勵規則不會帶到下一個個案', async ({ page }) => {
  await signIn(page, 'coach');
  await openCase(page, '王奶奶');
  const nav = mainNav(page);
  const screen = page.getByRole('main');
  const enabled = screen.getByRole('checkbox', { name: '啟用運動量提醒' });
  const minimum = screen.getByRole('spinbutton', { name: '每週最低場次' });
  const maximum = screen.getByRole('spinbutton', { name: '每週分鐘上限' });
  const save = screen.getByRole('button', { name: '儲存規則' });

  await nav.getByRole('button', { name: '運動量提醒' }).click();
  await enabled.check();
  await minimum.fill('3');
  await maximum.fill('130');
  await save.click();
  await expect(screen.getByRole('status').filter({ hasText: '規則已儲存' })).toBeVisible();
  await expect(screen.getByRole('heading', { name: '依已儲存門檻試算' })).toBeVisible();
  await expect(screen.getByText('本週的紀錄將於', { exact: false })).toBeVisible();
  await page.reload();
  await openCase(page, '王奶奶');
  await nav.getByRole('button', { name: '運動量提醒' }).click();
  await expect(minimum).toHaveValue('3');
  await expect(maximum).toHaveValue('130');
  await expect(enabled).toBeChecked();

  await minimum.fill('4');
  await page.route('**/api/exercise-encouragement?caseId=CP-001', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const view = await response.json() as EncouragementView;
    await route.fulfill({ response, json: { ...view, events: [{
      weekStart: '2026-11-23', weekEnd: '2026-11-29', kind: 'above-plan',
      createdAt: '2026-11-30T00:00:00+08:00', message: '上一週運動分鐘超出設定，請確認安排。',
    }] } satisfies EncouragementView });
  }, { times: 1 });
  await screen.getByRole('button', { name: '重新載入結果' }).click();
  await expect(screen.getByRole('status').filter({ hasText: '提醒結果已更新' })).toBeVisible();
  await expect(screen.getByRole('heading', { name: '實際提醒紀錄' })).toBeVisible();
  await expect(screen.getByText('評估週次 2026/11/23 至 2026/11/29')).toBeVisible();
  await expect(screen.getByText('已標記運動量偏高')).toBeVisible();
  await expect(minimum).toHaveValue('4');

  await enabled.uncheck();
  await save.click();
  await expect(screen.getByRole('status').filter({ hasText: '規則已儲存' })).toBeVisible();
  await expect(screen.getByText('自動提醒已停用，先前的提醒仍會保留。')).toBeVisible();
  await nav.getByRole('button', { name: '服務個案' }).click();
  await openCase(page, '陳伯伯');
  await nav.getByRole('button', { name: '運動量提醒' }).click();
  await expect(screen.getByText('尚未設定規則')).toBeVisible();
  await expect(enabled).not.toBeChecked();
  await expect(screen.getByText('此個案目前沒有長輩登入帳號', { exact: false })).toBeVisible();

  await page.route('**/api/exercise-encouragement?caseId=CP-002', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({ status: 403, json: { error: '目前帳號沒有這位長輩的運動提醒設定權限。' } });
  });
  await minimum.fill('3');
  await maximum.fill('130');
  await save.click();
  await expect(screen.getByRole('alert')).toContainText('沒有這位長輩的運動提醒設定權限');
  await expect(save).toHaveCount(0);
  await expect(screen.getByRole('heading', { name: '依已儲存門檻試算' })).toHaveCount(0);
});
