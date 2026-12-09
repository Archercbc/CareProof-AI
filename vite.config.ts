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
  },
});
