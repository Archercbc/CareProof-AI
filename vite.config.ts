import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      // 保留原本的 Host，後端的同源檢查才會與瀏覽器送出的 Origin 一致
      '/api': { target: `http://127.0.0.1:${process.env.PORT ?? 4173}`, changeOrigin: false },
    },
  },
  build: {
    outDir: 'backend/public',
    emptyOutDir: true,
    // 推播 worker 需位於網站根目錄，才能在長輩關掉頁面後從通知開啟工作區。
    rollupOptions: {
      input: { index: 'index.html', 'push-sw': 'push-sw.ts' },
      output: {
        entryFileNames: ({ name }) => name === 'push-sw' ? 'push-sw.js' : 'assets/[name]-[hash].js',
      },
    },
  },
});
