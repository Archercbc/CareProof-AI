import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';

const host = '127.0.0.1';
const port = Number(process.env.PORT ?? '4173');
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT 必須是 1 至 65535 的整數。');
}

const webRoot = import.meta.url.endsWith('.js')
  ? fileURLToPath(new URL('../../web/', import.meta.url))
  : undefined;

createApp({ webRoot }).listen(port, host, () => {
  console.log(`CareProof Demo http://${host}:${port}`);
});
