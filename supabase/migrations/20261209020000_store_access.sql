-- K2b store-access：授權連結、邀請、具名紀錄。登入 session 的 Map 這一輪不動（server/access.ts:74）。
-- account_id 不下外鍵：帳號目錄現在是 TypeScript 常數（access.ts:12-21），K3 才有 profiles。
-- 時間一律 text（ISO，Z 結尾），由 Date.parse 比較（access.ts:78、83）。
-- 新到舊：seq desc。

-- 對應 createAccess 的初始 links（access.ts:70-72）。「空庫才種子」的認領列。
create table access_seed (
  case_id text primary key references cases (id),
  seeded_at text not null
);

-- links（access.ts:70；unshift：access.ts:184）。型別 Link，shared/access.ts:25-35。
-- Link.account 不存，用 account_id 到目錄還原。Link.status 不存，由 linkStatus 推導（access.ts:76-79）。
-- scopes 存授權當下複製的陣列（makeLink，access.ts:55）。
create table access_links (
  case_id text not null references cases (id),
  id text not null,
  seq integer not null,
  account_id text not null,
  scopes text[] not null,
  granted_at text not null,
  expires_at text not null,
  notifications boolean not null,
  revoked_at text,
  primary key (case_id, id),
  unique (case_id, seq)
);

-- invitations（access.ts:73；unshift：access.ts:159）。內部型別 StoredInvite，access.ts:35；公開型別 Invite，shared/access.ts:37-46。
-- 只存 code 的 sha256（access.ts:167）。'expired' 由 inviteStatus 推導（access.ts:81-84），不入庫。
-- code_digest 全域唯一：accept 用 codeDigest 查找，沒有 case 條件（access.ts:173-174）。
create table access_invitations (
  case_id text not null references cases (id),
  id text not null,
  seq integer not null,
  account_id text not null,
  days integer not null check (days in (7, 30, 90)),
  issued_at text not null,
  expires_at text not null,
  status text not null check (status in ('pending', 'accepted', 'revoked')),
  code_digest text not null unique,
  primary key (case_id, id),
  unique (case_id, seq)
);

-- reviews（app.ts:179；unshift：app.ts:328）。型別 Review，shared/access.ts:61-67。
-- 去重鍵對應 app.ts:327 的 some(author.id, note, versionId)。
-- 外鍵 on delete cascade：reset 刪掉 record_versions 時，具名紀錄跟著清掉，對應 app.ts:311 的 reviews.length = 0。
create table reviews (
  case_id text not null references cases (id),
  id text not null,
  seq integer not null,
  version_id text not null,
  author_id text not null,
  author_name text not null,
  author_organization text,
  recorded_at text not null,
  note text not null,
  primary key (case_id, id),
  unique (case_id, seq),
  unique (case_id, version_id, author_id, note),
  foreign key (case_id, version_id) references record_versions (case_id, id) on delete cascade
);
