-- 舊端點沒有記錄註冊時的 Auth 身分，不能把它們直接轉給目前的登入者。
-- 保留個案的提醒時間，裝置須由本人重新啟用。
delete from careproof_notify.phones;
alter table careproof_notify.phones
  add column auth_user_id uuid not null,
  add column auth_created_us text not null;
create index phones_account on careproof_notify.phones (account_id);

create table careproof_notify.test_limits (
  account_id text primary key references profiles(id) on delete cascade,
  next_at bigint not null
);
alter table careproof_notify.test_limits enable row level security;

-- 換綁再改回也不恢復舊裝置，佇列隨外鍵一併移除。
create function careproof_notify.detach_phones() returns trigger
language plpgsql set search_path = '' as $$
begin
  delete from careproof_notify.phones where account_id = old.id;
  delete from careproof_notify.test_limits where account_id = old.id;
  return new;
end;
$$;
create trigger detach_phones after update of auth_user_id, role on profiles
for each row when (old.auth_user_id is distinct from new.auth_user_id or old.role is distinct from new.role)
execute function careproof_notify.detach_phones();
