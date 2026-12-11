-- 推播端點和加密金鑰只供後端使用，放在 Supabase Data API 未開放的 schema。
create schema careproof_notify;
revoke all on schema careproof_notify from public;

create table careproof_notify.settings (
  account_id text primary key references profiles(id) on delete cascade,
  reminders jsonb not null check (jsonb_typeof(reminders) = 'array')
);

create table careproof_notify.phones (
  id bigint generated always as identity primary key,
  account_id text not null references profiles(id) on delete cascade,
  endpoint text not null unique,
  keys jsonb not null
);

-- 只保留短期的投遞狀態。時間欄位是 Unix 毫秒數，retry_at 為 null 表示已送出。
create table careproof_notify.deliveries (
  phone_id bigint not null references careproof_notify.phones(id) on delete cascade,
  kind text not null,
  local_time text not null,
  due_at bigint not null,
  attempts integer not null default 0,
  retry_at bigint,
  primary key (phone_id, kind, due_at)
);

alter table careproof_notify.settings enable row level security;
alter table careproof_notify.phones enable row level security;
alter table careproof_notify.deliveries enable row level security;
