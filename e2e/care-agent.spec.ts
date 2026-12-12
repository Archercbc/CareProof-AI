import { expect, test, type Request } from '@playwright/test';
import { mainNav, openCase, signIn } from './helpers';

test('居服 Agent 依目前個案說明中止，交班報告存檔後可回查', async ({ page }) => {
  await signIn(page, 'care');
  await openCase(page, '許爺爺');
  const nav = mainNav(page);
  const careAgent = nav.getByRole('button', { name: /^居服 Agent/ });
  await careAgent.click();
  const attention = page.locator('#care-attention');
  await expect(attention).toContainText('TSX-801');
  await expect(attention).toContainText('長輩自述不適後中止');
  await expect(attention).not.toContainText('心率超過設定上限');

  const question = page.getByRole('textbox', { name: '想說的話' });
  await question.fill('這次為什麼停？');
  await question.press('Enter');
  await expect(page.getByRole('list', { name: '對話' })).toContainText(/TSX-801.*自述不適/);

  const report = page.locator('#care-handoff-report');
  const draft = report.getByRole('textbox', { name: '交班報告草稿' });
  const save = report.getByRole('button', { name: '確認並儲存報告' });
  await page.getByRole('link', { name: '寫交班報告' }).click();
  await expect(report).toBeFocused();
  await expect(draft).toHaveValue(/許爺爺.*[\s\S]*TSX-801/);
  const template = await draft.inputValue();
  await draft.fill('交'.repeat(3001));
  await expect(draft).toHaveAttribute('aria-invalid', 'true');
  await expect(report.getByRole('alert')).toContainText('請刪除至少 1 字');
  await expect(save).toBeDisabled();
  const note = '下次交班先核對長輩的回覆。';
  await draft.fill(template + '\n' + note);
  await save.click();
  await expect(report.getByRole('status')).toContainText('已儲存');

  await nav.getByRole('button', { name: '照護工作台', exact: true }).click();
  await expect(page.getByRole('heading', { name: '交班摘要' })).toBeVisible();
  await careAgent.click();
  const saved = report.locator('details').first();
  await saved.locator('summary').click();
  await expect(saved).toContainText(note);
  await expect(saved).toContainText('TSX-801');

  await nav.getByRole('button', { name: '服務個案', exact: true }).click();
  await openCase(page, '陳伯伯');
  await careAgent.click();
  await expect(attention).toContainText('TSX-100');
  await expect(report.getByText('這位個案尚未儲存交班報告。')).toBeVisible();
  await expect(report.locator('details')).toHaveCount(0);
  await expect(report).not.toContainText(note);
});

test('切換個案時，舊個案的交班存檔回應不會關閉新個案', async ({ page }) => {
  const handoffPost = (request: Request) => request.method() === 'POST'
    && new URL(request.url()).pathname === '/api/care-handoffs';
  let reply!: () => void;
  const delayedReply = new Promise<void>((resolve) => { reply = resolve; });
  await page.route('**/api/care-handoffs?*', async (route) => {
    if (!handoffPost(route.request())) return route.continue();
    await delayedReply;
    if (!route.request().failure()) {
      await route.fulfill({ status: 403, json: { error: '舊個案的照護授權已撤回。' } });
    }
  });

  await signIn(page, 'care');
  await openCase(page, '許爺爺');
  const nav = mainNav(page);
  const careAgent = nav.getByRole('button', { name: /^居服 Agent/ });
  await careAgent.click();

  const report = page.locator('#care-handoff-report');
  const save = report.getByRole('button', { name: '確認並儲存報告' });
  const saveStarted = page.waitForRequest(handoffPost);
  const saveEnded = Promise.race([
    page.waitForEvent('requestfailed', handoffPost).then(() => 'aborted'),
    page.waitForEvent('requestfinished', handoffPost).then(() => 'completed'),
  ]);

  try {
    await save.click();
    await saveStarted;
    await nav.getByRole('button', { name: '服務個案', exact: true }).click();
    await openCase(page, '陳伯伯');
    await careAgent.click();
    await expect(page.locator('#care-current-status')).toContainText('陳伯伯');
  } finally {
    reply();
  }

  expect(await saveEnded).toBe('aborted');
  await expect(page.locator('#care-current-status')).toContainText('陳伯伯');
  await expect(page.getByText('舊個案的照護授權已撤回。')).toHaveCount(0);
});
