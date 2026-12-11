import { createECDH, ECDH } from 'node:crypto';
import { sendNotification } from 'web-push';
import { reminderCopy, reminderKinds, reminderLimit, type PhoneSubscription, type Reminder } from '../shared/reminders.js';
import { DemoError } from './demo.js';
import type { PushSender } from './reminders.js';

export type PhonePush = { publicKey: string; send: PushSender };

export function parseReminders(value: unknown): Reminder[] {
  if (!Array.isArray(value) || value.length > reminderLimit) throw new DemoError(400, '請確認每日提醒數量。');
  const seen = new Set<string>();
  return value.map((item) => {
    if (!item || !reminderKinds.includes(item.kind) || typeof item.time !== 'string'
      || !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.time)) {
      throw new DemoError(400, '請確認提醒項目及時間。');
    }
    const key = item.kind + item.time;
    if (seen.has(key)) throw new DemoError(400, '同一項提醒的時間重複了。');
    seen.add(key);
    return { kind: item.kind, time: item.time };
  }).sort((a, b) => a.time.localeCompare(b.time));
}

export function phoneEndpoint(value: unknown): string {
  const invalid = () => new DemoError(400, '請重新開啟這台裝置的通知。');
  if (typeof value !== 'string' || value.length > 2048 || !URL.canParse(value)) throw invalid();
  const url = new URL(value);
  // 伺服器只向瀏覽器的推播服務發送，避免將任意使用者網址當作請求目標。
  const supported = ['fcm.googleapis.com', 'web.push.apple.com', 'updates.push.services.mozilla.com'].includes(url.hostname)
    || url.hostname.endsWith('.notify.windows.com') || url.hostname.endsWith('.push.apple.com');
  if (!supported || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.pathname === '/') {
    throw invalid();
  }
  return url.href;
}

function isKey(value: unknown, bytes: number): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value)
    && value.length === Math.ceil(bytes * 4 / 3) && Buffer.from(value, 'base64url').length === bytes;
}

export function phoneSubscription(value: unknown): PhoneSubscription {
  const invalid = () => new DemoError(400, '裝置訂閱資料不完整，請重新開啟通知。');
  if (!value || typeof value !== 'object' || !('endpoint' in value) || !('keys' in value)) throw invalid();
  const endpoint = phoneEndpoint(value.endpoint);
  const keys = value.keys;
  if (!keys || typeof keys !== 'object' || !('p256dh' in keys) || !('auth' in keys)
    || !isKey(keys.p256dh, 65) || !isKey(keys.auth, 16)) throw invalid();
  try {
    ECDH.convertKey(Buffer.from(keys.p256dh, 'base64url'), 'prime256v1');
  } catch {
    throw invalid();
  }
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

export function createPhonePush(env: NodeJS.ProcessEnv): PhonePush | undefined {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = env;
  if (!publicKey && !privateKey && !subject) return;
  if (!subject || !/^(mailto:|https:\/\/)/.test(subject) || !URL.canParse(subject)
    || !isKey(publicKey, 65) || !isKey(privateKey, 32)) throw new Error('請確認 VAPID 設定。');
  const pair = createECDH('prime256v1');
  pair.setPrivateKey(Buffer.from(privateKey, 'base64url'));
  if (pair.getPublicKey().toString('base64url') !== publicKey) throw new Error('VAPID 公私鑰不相符。');
  return {
    publicKey,
    async send(subscription, kind, eventId) {
      const { title, body } = kind === 'test'
        ? { title: '手機通知已開啟', body: '這是 CareProof 的測試通知，點一下就能查看提醒。' }
        : reminderCopy[kind];
      const requiresDisplay = new URL(subscription.endpoint).hostname.endsWith('.push.apple.com');
      await sendNotification(subscription, JSON.stringify({ kind, title, body, eventId, requiresDisplay }), {
        ...(eventId && { topic: eventId }),
        vapidDetails: { subject, publicKey, privateKey }, TTL: 300, timeout: 10_000,
      });
    },
  };
}
