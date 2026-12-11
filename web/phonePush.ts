import { post, RequestError } from './client';

export function phoneIssue(): string | null {
  if (!window.isSecureContext) return '請用 HTTPS 網址開啟 CareProof，才能使用手機通知。';
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const installed = window.matchMedia('(display-mode: standalone)').matches
    || ('standalone' in navigator && navigator.standalone === true);
  if (ios && !installed) {
    return '請用 Safari 開啟，點「分享」→「加入主畫面」，再從主畫面開啟 CareProof。';
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return '這個瀏覽器無法接收推播。請更新系統，或改用支援推播的瀏覽器。';
  }
  if (Notification.permission === 'denied') return '通知已被封鎖。請先在裝置或瀏覽器設定中允許 CareProof 傳送通知。';
  return null;
}

export async function currentPhone(): Promise<PushSubscription | null> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  const registration = await navigator.serviceWorker.getRegistration('/');
  return registration?.pushManager.getSubscription() ?? null;
}

async function removePhone(subscription: PushSubscription) {
  await post('/api/reminders/unsubscribe', { endpoint: subscription.endpoint });
  await subscription.unsubscribe();
}

function decodeKey(publicKey: string) {
  return Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}

export function usesPhoneKey(phone: PushSubscription, publicKey: string) {
  const previous = phone.options.applicationServerKey;
  const key = decodeKey(publicKey);
  return previous && previous.byteLength === key.length && new Uint8Array(previous).every((byte, i) => byte === key[i]);
}

// 僅由「開啟手機通知」按鈕觸發，iOS 的權限要求必須發生在使用者點按時。
export async function enablePhone(publicKey: string): Promise<PushSubscription> {
  const issue = phoneIssue();
  if (issue) throw new Error(issue);
  if (Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') {
    throw new Error(phoneIssue() ?? '還沒允許通知。想收到提醒時，請再按一次開啟。');
  }
  await navigator.serviceWorker.register(import.meta.env.DEV ? '/push-sw.ts' : '/push-sw.js', { scope: '/' });
  const { pushManager } = await navigator.serviceWorker.ready;
  let current = await pushManager.getSubscription();
  if (current && !usesPhoneKey(current, publicKey)) {
    await removePhone(current);
    current = null;
  }
  const phone = current ?? await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeKey(publicKey) });
  const { endpoint, keys } = phone.toJSON();
  try {
    await post('/api/reminders/subscribe', { subscription: { endpoint, keys } });
    return phone;
  } catch (error) {
    // 新訂閱若未成功綁定，讓下一次點按能從乾淨狀態重試。
    if (!current) await phone.unsubscribe().catch(() => {});
    throw error;
  }
}

export async function disablePhone(): Promise<void> {
  const phone = await currentPhone();
  if (phone) await removePhone(phone);
}

export async function testPhone(): Promise<void> {
  const phone = await currentPhone();
  if (!phone) throw new Error('請先在這台裝置開啟手機通知。');
  try {
    await post('/api/reminders/test', { endpoint: phone.endpoint });
  } catch (error) {
    if (error instanceof RequestError && error.status === 410) {
      // 只清除這次測試失效的訂閱，保留其他分頁剛換好的端點或金鑰。
      const current = await currentPhone().catch(() => null);
      if (current?.endpoint === phone.endpoint) {
        const before = phone.toJSON().keys;
        const after = current.toJSON().keys;
        if (before?.auth === after?.auth && before?.p256dh === after?.p256dh) await phone.unsubscribe().catch(() => {});
      }
    }
    throw error;
  }
}
