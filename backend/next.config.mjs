import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// 環境變數檔（repo 根目錄的 .env.local）由 server/host.ts 初始化時載入

export default {
  outputFileTracingRoot: root,
  agentRules: false,
  experimental: {
    agentUpgrade: false,
    // 後端用 NodeNext 的寫法 import './x.js'，實際檔案是 .ts
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
  },
  serverExternalPackages: ['@electric-sql/pglite', 'pg'],
  async rewrites() {
    // Vite 建置的前端放在 backend/public，首頁要明確指向 index.html
    return [{ source: '/', destination: '/index.html' }];
  },
};
