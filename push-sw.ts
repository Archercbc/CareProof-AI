/// <reference lib="webworker" />

const careProofWorker = globalThis as unknown as ServiceWorkerGlobalScope;

careProofWorker.addEventListener('push', (event) => {
  let message;
  try {
    message = event.data?.json();
  } catch {
    // 內容損毀時仍顯示一則能點回站內的通知。
  }
  const title = typeof message?.title === 'string' ? message.title : 'CareProof 照護提醒';
  const body = typeof message?.body === 'string' ? message.body : '請開啟 CareProof 查看提醒。';
  event.waitUntil(careProofWorker.registration.showNotification(title, {
    body, icon: '/careproof-192.png', lang: 'zh-Hant',
  }));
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
