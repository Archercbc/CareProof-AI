/// <reference types="vite/client" />

// 前端只讀這兩個公開的環境變數；secret key 不能進前端
interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}
