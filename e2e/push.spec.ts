/// <reference lib="webworker" />

import { expect, test, type Page } from '@playwright/test';

// Headless Shell 沒有系統通知服務，這些案例需要使用完整的無頭 Chromium。
test.use({ channel: 'chromium' });

const message = { kind: 'water', title: '喝水提醒', body: '休息一下，記得喝水。' };
const first = { ...message, eventId: '0123456789abcdef0123456789abcdef' };
const next = { ...message, eventId: 'fedcba9876543210fedcba9876543210' };

async function backgroundPush(page: Page) {
  const context = page.context();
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

  async function deliver(...messages: object[]) {
    // CDP 只確認事件已送出。等到每次 waitUntil 結束，才能斷言通知沒有重新出現。
    const completed = await worker.evaluateHandle((count) => {
      const { waitUntil } = PushEvent.prototype;
      const outcomes: Promise<boolean>[] = [];
      const done = new Promise<boolean[]>((resolve) => {
        PushEvent.prototype.waitUntil = function (promise) {
          waitUntil.call(this, promise);
          outcomes.push(promise.then(() => true, () => false));
          if (outcomes.length === count) {
            PushEvent.prototype.waitUntil = waitUntil;
            resolve(Promise.all(outcomes));
          }
        };
      });
      return { done };
    }, messages.length);
    await Promise.all(messages.map((data) => cdp.send('ServiceWorker.deliverPushMessage', {
      origin, registrationId: registrationId!, data: JSON.stringify(data),
    })));
    return completed.evaluate(({ done }) => done);
  }

  const notifications = () => worker.evaluate(async () => {
    const notices = await (globalThis as unknown as ServiceWorkerGlobalScope).registration.getNotifications();
    return notices.map(({ title, body, tag }) => ({ title, body, tag }));
  });
  async function restart() {
    await cdp.send('ServiceWorker.stopAllWorkers');
    await cdp.send('ServiceWorker.startWorker', { scopeURL: origin + '/' });
  }
  return { worker, deliver, notifications, restart };
}

test('關閉所有 CareProof 分頁後，無識別碼或格式錯誤的推播仍各自顯示', async ({ page }) => {
  const { deliver, notifications } = await backgroundPush(page);
  const invalid = { ...message, eventId: 'invalid' };
  await deliver(message, message, invalid, invalid, { ...message, eventId: [first.eventId] });
  expect(await notifications()).toEqual(Array(5).fill({ title: message.title, body: message.body, tag: '' }));
});

test('並發重送只顯示一次，不合併同類別的其他時段', async ({ page }) => {
  const { worker, deliver, notifications } = await backgroundPush(page);
  // 相同 tag 會互相取代，僅檢查通知中心無法發現重複呼叫。
  const shown = await worker.evaluateHandle(() => {
    const { registration } = globalThis as unknown as ServiceWorkerGlobalScope;
    const show = registration.showNotification.bind(registration);
    const tags: string[] = [];
    registration.showNotification = (title, options) => {
      tags.push(options?.tag ?? '');
      return show(title, options);
    };
    return tags;
  });
  await deliver(first, first, next);
  expect((await shown.jsonValue()).sort()).toEqual([first.eventId, next.eventId]);
  const notices = await notifications();
  expect(notices.map((notice) => notice.tag).sort()).toEqual([first.eventId, next.eventId]);
});

test('要求每次顯示的推播使用同一個 tag 更新通知，不會靜默略過', async ({ page }) => {
  const { deliver, notifications } = await backgroundPush(page);
  const apple = { ...first, requiresDisplay: true };
  await deliver(apple);
  await deliver({ ...apple, body: '再次送達' });
  expect(await notifications()).toEqual([{ title: first.title, body: '再次送達', tag: first.eventId }]);
});

test('通知關閉並重啟 Worker 後，舊事件不再顯示，新事件仍可送達', async ({ page }) => {
  const { worker, deliver, notifications, restart } = await backgroundPush(page);
  await deliver(first);
  expect(await notifications()).toHaveLength(1);
  await worker.evaluate(async () => {
    const { registration } = globalThis as unknown as ServiceWorkerGlobalScope;
    for (const notice of await registration.getNotifications()) notice.close();
  });
  await expect.poll(notifications).toEqual([]);
  await restart();
  await deliver(first, next);
  expect((await notifications()).map((notice) => notice.tag)).toEqual([next.eventId]);
});

test('通知顯示失敗後，同一事件可重試', async ({ page }) => {
  const { worker, deliver, notifications } = await backgroundPush(page);
  await worker.evaluate(() => {
    const { registration } = globalThis as unknown as ServiceWorkerGlobalScope;
    const show = registration.showNotification;
    registration.showNotification = async () => {
      registration.showNotification = show;
      throw new Error('模擬首次顯示失敗');
    };
  });
  expect(await deliver(first)).toEqual([false]);
  expect(await notifications()).toEqual([]);
  expect(await deliver(first)).toEqual([true]);
  expect((await notifications()).map((notice) => notice.tag)).toEqual([first.eventId]);
});
