import { expect, test, type Page, type Route } from '@playwright/test';
import { loginHeading, mainNav, signIn, signOut } from './helpers';

async function openSchedule(page: Page) {
  await mainNav(page).getByRole('button', { name: '我的提醒', exact: true }).click();
  await expect(page.getByRole('button', { name: '新增喝水時間', exact: true })).toBeVisible();
}

function scheduleTimes(page: Page) {
  return page.getByRole('button', { name: /^修改.*時間 / }).evaluateAll(
    (buttons) => buttons.map((button) => button.getAttribute('aria-label')!).sort(),
  );
}

async function tellAssistant(page: Page, message: string) {
  await page.getByRole('textbox', { name: '想說的話' }).fill(message);
  await page.getByRole('button', { name: '送出問題' }).click();
}

function trackScheduleWrites(page: Page) {
  const writes: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/reminders') writes.push(req.url());
  });
  return writes;
}

test('聊天室確認後立即切到我的提醒，仍會儲存修改過的時間並在重新登入後保留', async ({ page }) => {
  await signIn(page, 'elder');
  await openSchedule(page);
  const original = await scheduleTimes(page);
  const savedLabel = '修改喝水時間 09:17';
  expect(original).not.toContain(savedLabel);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const writes = trackScheduleWrites(page);
  try {
    await mainNav(page).getByRole('button', { name: '照護小幫手' }).click();
    await tellAssistant(page, '每天早上九點提醒我喝水');
    const draft = page.getByRole('form', { name: '確認喝水提醒' });
    const time = draft.getByLabel('提醒時間', { exact: true });
    await expect(time).toHaveValue('09:00');
    await time.fill('09:17');
    expect(writes).toHaveLength(0);

    // 在寫入前暫停讀取，讓切頁一定發生在儲存完成前。
    const held: Route[] = [];
    await page.route('**/api/reminders', (route) => { held.push(route); }, { times: 1 });
    await button('確認新增').click();
    await expect.poll(() => held.length).toBe(1);
    expect(held[0].request().method()).toBe('GET');
    await mainNav(page).getByRole('button', { name: '我的提醒', exact: true }).click();
    await expect(page.getByRole('heading', { name: '我的提醒', exact: true })).toBeVisible();
    await held[0].continue();
    await expect(button(savedLabel)).toBeVisible();
    expect(writes).toHaveLength(1);
    expect(await scheduleTimes(page)).toEqual([...original, savedLabel].sort());
    await signOut(page);
    await signIn(page, 'elder');
    await openSchedule(page);
    await expect(button(savedLabel)).toBeVisible();
    expect(await scheduleTimes(page)).toEqual([...original, savedLabel].sort());
  } finally {
    if (await loginHeading(page).isVisible()) await signIn(page, 'elder');
    await openSchedule(page);
    if (await button(savedLabel).isVisible()) {
      await button(savedLabel).click();
      await button('移除這個時間').click();
      await expect(button(savedLabel)).toHaveCount(0);
    }
  }
});

test('聊天室辨識運動與吃藥提醒，長輩取消後不會變更時間表', async ({ page }) => {
  await signIn(page, 'elder');
  await openSchedule(page);
  const original = await scheduleTimes(page);
  await mainNav(page).getByRole('button', { name: '照護小幫手' }).click();
  const writes = trackScheduleWrites(page);
  for (const [message, kind, expectedTime] of [
    ['下午四點半提醒我運動', '運動', '16:30'],
    ['晚上八點半提醒我吃藥', '吃藥', '20:30'],
  ]) {
    await tellAssistant(page, message);
    const draft = page.getByRole('form', { name: `確認${kind}提醒` });
    const time = draft.getByLabel('提醒時間', { exact: true });
    await expect(time).toHaveValue(expectedTime);
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect(time).toHaveCount(0);
  }
  await tellAssistant(page, '我的吃藥提醒在晚上八點嗎？');
  await expect(page.getByRole('log')).toContainText(/每天的提醒有|目前尚未設定提醒/);
  await expect(page.getByRole('form', { name: '確認吃藥提醒' })).toHaveCount(0);
  await page.getByRole('button', { name: '查看我的提醒', exact: true }).click();
  await expect(page.getByRole('button', { name: '新增喝水時間', exact: true })).toBeVisible();
  expect(writes).toHaveLength(0);
  expect(await scheduleTimes(page)).toEqual(original);
});

test('文字更正會更新原本的吃藥草稿，後續訊息無法辨識或連線失敗時仍可確認', async ({ page }) => {
  await signIn(page, 'elder');
  await mainNav(page).getByRole('button', { name: '照護小幫手' }).click();
  const writes = trackScheduleWrites(page);
  const draft = page.getByRole('form', { name: '確認吃藥提醒' });
  const time = draft.getByLabel('提醒時間', { exact: true });
  await tellAssistant(page, '晚上八點提醒我吃藥');
  await expect(time).toHaveValue('20:00');
  await tellAssistant(page, '改成晚上九點');
  await expect(time).toHaveValue('21:00');

  await Promise.all([
    page.waitForResponse('**/api/chat'),
    tellAssistant(page, '改成吃完飯以後'),
  ]);
  await expect(draft.getByRole('button', { name: '確認新增' })).toBeEnabled();
  await expect(time).toHaveValue('21:00');

  await page.route('**/api/chat', (route) => route.fulfill({
    status: 503, json: { error: '聊天室暫時無法連線，請稍後再試。' },
  }), { times: 1 });
  await tellAssistant(page, '改成晚上十點');
  await expect(page.getByRole('alert').filter({ hasText: '聊天室暫時無法連線' })).toBeVisible();
  await expect(time).toHaveValue('21:00');
  await expect(draft.getByRole('button', { name: '確認新增' })).toBeEnabled();
  await draft.getByRole('button', { name: '取消' }).click();
  await expect(draft).toHaveCount(0);
  expect(writes).toHaveLength(0);
});
