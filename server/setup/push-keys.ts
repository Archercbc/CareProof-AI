import { existsSync, writeFileSync } from 'node:fs';
import { generateVAPIDKeys } from 'web-push';

const file = '.env.push.local';
if (existsSync(file)) {
  console.log('已經有手機推播金鑰，沿用原設定。');
} else {
  const { publicKey, privateKey } = generateVAPIDKeys();
  const content = [
    'VAPID_SUBJECT=https://github.com/ola-ola-hackthon/CareProof-AI',
    'VAPID_PUBLIC_KEY=' + publicKey,
    'VAPID_PRIVATE_KEY=' + privateKey,
    '',
  ].join('\n');
  writeFileSync(file, content, { mode: 0o600, flag: 'wx' });
  console.log('已建立 .env.push.local，請妥善保存，重新啟動伺服器後生效。');
}
