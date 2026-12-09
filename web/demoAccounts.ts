import type { Role } from '../shared/demo.js';

const demoDomain = 'careproof.test';

// 帳號欄位不含 @ 時視為展示帳號名稱，轉成 Supabase 裡的 email；含 @ 就當成 email
export function emailOf(account: string) {
  const text = account.trim().toLowerCase();
  return text.includes('@') ? text : `${text}@${demoDomain}`;
}

// 本機示範環境的公開密碼：登入頁點選帳號時帶入，展示模式切換角色時也用它登入。
// 遠端環境的 seed 腳本拒絕使用這些密碼，所以它們不會是任何遠端帳號的密碼。
export const demoPasswords: Record<Role, string> = {
  elder: 'Elder@CareProof26',
  family: 'Family@CareProof26',
  care: 'Care@CareProof26',
  coach: 'Coach@CareProof26',
  medical: 'Medical@CareProof26',
};
