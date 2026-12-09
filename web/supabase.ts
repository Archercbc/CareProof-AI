import { createClient } from '@supabase/supabase-js';

// 只用兩個公開的環境變數；缺任何一個時不丟例外，讓 App 在啟動畫面說明
const url = import.meta.env.VITE_SUPABASE_URL;
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

export class SupabaseConfigError extends Error {
  constructor() {
    super('前端缺少 Supabase 設定：請先執行 npm run db:env 再重新啟動。');
  }
}

// 登入狀態（含自動更新）交給 supabase-js 預設的儲存方式
const supabase = url && publishableKey ? createClient(url, publishableKey) : undefined;

export function requireSupabase() {
  if (!supabase) throw new SupabaseConfigError();
  return supabase;
}

// 目前的 access token；沒有登入、或沒有設定時是 null。getSession 會視需要自動更新
export async function accessToken() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

// 只清掉這個瀏覽器的 session（scope: 'local'）並讓它在 Supabase 端失效；失敗也不丟錯，本機的登入狀態照樣清掉
export async function signOutLocal() {
  try {
    await supabase?.auth.signOut({ scope: 'local' });
  } catch {
    // 網路問題時 supabase-js 仍已清掉本機狀態
  }
}
