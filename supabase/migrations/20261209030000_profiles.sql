-- 帳號。id 沿用原本的帳號代號（elder、family…），授權連結與具名紀錄的 account_id 指向它。
-- auth_user_id 是 Supabase Auth 使用者的 uuid；不下外鍵（PGlite 沒有 auth schema）。
create table profiles (
  id text primary key,
  seq integer generated always as identity,
  auth_user_id uuid not null unique,
  username text not null unique,
  name text not null,
  role text not null check (role in ('elder', 'family', 'care', 'coach', 'medical')),
  organization text,
  scopes text[] not null
);

-- 這些表在 profiles 之前就建立了，現在補上外鍵：授權與具名紀錄不能指向不存在的帳號。
-- not valid：既有資料庫可能已有種子列而 profiles 還是空的；新寫入一律檢查。
alter table access_links add constraint access_links_account_fk
  foreign key (account_id) references profiles (id) not valid;
alter table access_invitations add constraint access_invitations_account_fk
  foreign key (account_id) references profiles (id) not valid;
alter table reviews add constraint reviews_author_fk
  foreign key (author_id) references profiles (id) not valid;
