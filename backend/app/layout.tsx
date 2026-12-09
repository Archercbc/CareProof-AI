import type { ReactNode } from 'react';

// 後端只提供 /api 與靜態檔，沒有 React 頁面；Next 要求有 root layout
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-Hant">
      <body>{children}</body>
    </html>
  );
}
