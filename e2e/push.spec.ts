import { expect, test } from '@playwright/test';

// Headless Shell 沒有系統通知服務，這個案例需要使用完整的無頭 Chromium。
test.use({ channel: 'chromium' });

test('關閉所有 CareProof 分頁後，背景推播仍會顯示提醒', async ({ page, context }) => {
  await page.goto('/');
  const origin = new URL(page.url()).origin;
  await context.grantPermissions(['notifications'], { origin });
  // 測試用的空白分頁只負責注入事件，關掉網站後仍能呼叫 Chromium。
  const observer = await context.newPage();
  const cdp = await context.newCDPSession(observer);
  let registrationId: string | undefined;
  cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
    const registration = registrations.find((item) => item.scopeURL === origin + '/');
    if (registration) registrationId = registration.registrationId;
  });
  await cdp.send('ServiceWorker.enable');
  const started = context.waitForEvent('serviceworker');
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/push-sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
  });
  const worker = await started;
  await expect.poll(() => registrationId).toBeTruthy();

  await page.close();
  expect(context.pages().map((tab) => tab.url())).toEqual(['about:blank']);
  const message = { kind: 'water', title: '喝水提醒', body: '休息一下，記得喝水。' };
  await cdp.send('ServiceWorker.deliverPushMessage', {
    origin, registrationId: registrationId!, data: JSON.stringify(message),
  });
  await expect.poll(() => worker.evaluate(async () => {
    const { registration } = globalThis as typeof globalThis & { registration: ServiceWorkerRegistration };
    const notifications = await registration.getNotifications();
    return notifications.map(({ title, body }) => ({ title, body }));
  })).toEqual([{ title: message.title, body: message.body }]);
});
