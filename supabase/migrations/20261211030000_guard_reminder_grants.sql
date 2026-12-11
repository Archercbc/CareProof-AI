-- 邀請只能透過後端建立及接受，避免有人直接寫入邀請表，干擾長輩撤權。
alter table public.access_invitations enable row level security;

-- 舊版的文字陣列可能由 Data API 寫入，無法確認長輩是否曾同意。
-- 只清除提醒管理權限，不更動個案的其他分享範圍、提醒時間或裝置。
update public.access_links set scopes = array_remove(scopes, 'reminder-manage')
  where 'reminder-manage' = any(scopes);
update public.profiles set scopes = array_remove(scopes, 'reminder-manage')
  where 'reminder-manage' = any(scopes);

create or replace function careproof_notify.clear_reminder_grants() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.id = 'elder' then
    update public.access_links set scopes = array_remove(scopes, 'reminder-manage')
      where case_id = 'CP-001' and 'reminder-manage' = any(scopes);
  elsif old.role = 'family' or new.role = 'family' then
    -- 換綁後舊畫面送來的同意也必須失效，保留其他授權及原來的期限。
    update public.access_links
      set scopes = array_remove(scopes, 'reminder-manage'), id = gen_random_uuid()::text
      where account_id = old.id and case_id = 'CP-001' and revoked_at is null;
  end if;
  return new;
end;
$$;

create or replace trigger clear_reminder_grants after update of auth_user_id, role on public.profiles
for each row when (old.auth_user_id is distinct from new.auth_user_id or old.role is distinct from new.role)
execute function careproof_notify.clear_reminder_grants();
