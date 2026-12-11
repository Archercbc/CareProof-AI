-- 授權所屬的兩個 Auth 帳號都必須在此時間之前建立。舊授權無建立依據，須重新確認。
update public.access_links set scopes = array_remove(scopes, 'reminder-manage')
  where 'reminder-manage' = any(scopes);
alter table public.access_links add column reminder_bound_at timestamptz not null default clock_timestamp();
