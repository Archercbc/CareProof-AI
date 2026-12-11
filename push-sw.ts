/// <reference lib="webworker" />

const careProofWorker = globalThis as unknown as ServiceWorkerGlobalScope;
const historyKey = '/__careproof/push-events';
let historyCache: Cache | undefined;
let recentIds: string[] | undefined;
let pending = Promise.resolve();

async function showOnce(eventId: string, show: () => Promise<void>) {
  if (!recentIds) {
    recentIds = [];
    try {
      historyCache = await careProofWorker.caches.open('careproof-push-v1');
      const saved = await (await historyCache.match(historyKey))?.json();
      if (Array.isArray(saved)) recentIds = saved;
    } catch {
      // 裝置無法讀取儲存空間時，仍可在本次 Worker 存活期間去重。
    }
  }
  if (recentIds.includes(eventId)) return;
  await show();
  // 顯示成功才記錄，僅保留最近 128 個事件識別碼，不儲存提醒內容。
  recentIds = [...recentIds, eventId].slice(-128);
  await historyCache?.put(historyKey, Response.json(recentIds)).catch(() => {});
}

careProofWorker.addEventListener('push', (event) => {
  let message;
  try {
    message = event.data?.json();
  } catch {
    // 內容損毀時仍顯示一則能點回站內的通知。
  }
  const title = typeof message?.title === 'string' ? message.title : 'CareProof 照護提醒';
  const body = typeof message?.body === 'string' ? message.body : '請開啟 CareProof 查看提醒。';
  const id = message?.eventId;
  const tag = typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) ? id : undefined;
  const show = () => careProofWorker.registration.showNotification(title, {
    body, tag, icon: '/careproof-192.png', lang: 'zh-Hant',
  });
  // Safari 要求每個 push 都立即顯示，重送以原 tag 更新，避免靜默處理導致權限被撤回。
  if (!tag || message.requiresDisplay === true) return event.waitUntil(show());

  // 同一 Worker 的推播可能同時到達。依序比對、顯示、寫入，失敗不阻塞下一次重試。
  const delivery = pending.then(() => showOnce(tag, show));
  pending = delivery.catch(() => {});
  event.waitUntil(delivery);
});

async function openReminders() {
  const target = new URL('/#reminders', careProofWorker.location.origin);
  const windows = await careProofWorker.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const current = windows.find((client) => new URL(client.url).pathname === '/');
  if (current) {
    // 點擊當下分頁可能剛好關閉，找不到原分頁就另開。
    const page = await current.navigate(target.href).catch(() => null);
    if (page) return page.focus();
  }
  return careProofWorker.clients.openWindow(target.href);
}

careProofWorker.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openReminders());
});
