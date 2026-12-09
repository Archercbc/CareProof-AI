-- K2a store-demo：個案活動狀態。對應 server/demo.ts createDemo() 的 state（initialState，demo.ts:460-489）。
-- cases 表（init migration）不動：server/db/db.test.ts 直接對它 insert (id, created_at)。

-- salt、sourceDigest。對應 demo.ts:461-462。reset 會換新的 salt（demo.ts:650），所以是這張表的 upsert。
create table case_state (
  case_id text primary key references cases (id),
  salt text not null,
  source_digest text not null
);

-- state.sessions（demo.ts:480；前插：demo.ts:642）。型別 Session，shared/demo.ts:34-58。
-- body 是 JSON.stringify(session) 的原樣字串，雜湊只認它（digestSource，demo.ts:355-357）。
-- 其他欄位只為了唯一鍵與排序，由同一個資料層函式從同一個 session 寫入。
-- 新到舊：seq desc。唯一鍵對應 sessionKey（demo.ts:390-392）。
create table exercise_sessions (
  case_id text not null references cases (id),
  id text not null,
  seq integer not null,
  session_date text not null,
  session_time text not null,
  equipment text not null check (equipment in ('cycle', 'arm', 'strength')),
  body text not null,
  primary key (case_id, id),
  unique (case_id, seq),
  unique (case_id, session_date, session_time, equipment)
);

-- state.extraIntake（demo.ts:481，push：demo.ts:643）。型別 IntakeRecord，shared/demo.ts:113-121。
-- 種子的 5 筆 intake 是 TypeScript 常數（demo.ts:232-253），不入庫。舊到新：seq asc。
create table extra_intake (
  case_id text not null references cases (id),
  id text not null,
  seq integer not null,
  received_at text not null,
  device text not null,
  session_id text,
  data_check text not null
    check (data_check in ('complete', 'gap', 'time-mismatch', 'duplicate', 'unknown-source')),
  handling text not null,
  display text not null,
  primary key (case_id, id),
  unique (case_id, seq)
);

-- state.extraAlerts（demo.ts:482，push：demo.ts:644）。型別 SafetyAlert，shared/demo.ts:98-108。
-- 種子的 2 筆 alert 是常數（demo.ts:207-230），不入庫。舊到新：seq asc。
create table extra_alerts (
  case_id text not null references cases (id),
  id text not null,
  seq integer not null,
  session_id text not null,
  occurred_at text not null,
  level text not null check (level in ('stop', 'watch')),
  title text not null,
  detail text not null,
  rule text not null,
  notified text not null,
  resolution text not null,
  primary key (case_id, id),
  unique (case_id, seq)
);

-- state.task（demo.ts:483）。型別 CareTask，shared/demo.ts:140-146。現況一個個案最多一筆，所以 case_id 即主鍵。
create table care_tasks (
  case_id text primary key references cases (id),
  id text not null,
  status text not null check (status in ('pending', 'accepted', 'adjusted', 'followup', 'closed')),
  report text not null,
  owner text not null,
  due text not null
);

-- state.help（demo.ts:484）。型別 HelpRequest，shared/demo.ts:148-151。
create table help_requests (
  case_id text primary key references cases (id),
  status text not null check (status in ('notified', 'accepted')),
  recipient text not null
);

-- state.timeline（demo.ts:463-469；push：record，demo.ts:526-529）。型別 TimelineEntry，shared/demo.ts:153-159。
-- 舊到新：seq asc；對外顯示的倒序在 TypeScript 排（demo.ts:521）。
create table timeline_events (
  case_id text not null references cases (id),
  id text not null,
  seq integer not null,
  occurred_at text not null,
  actor text not null,
  title text not null,
  detail text not null,
  primary key (case_id, id),
  unique (case_id, seq)
);

-- state.agentLog（demo.ts:255-288、486；push：log，demo.ts:531-534）。型別 AgentEntry，shared/demo.ts:124-131。
-- 舊到新：seq asc；倒序在 TypeScript 排（demo.ts:518）。
create table agent_log_entries (
  case_id text not null references cases (id),
  id text not null,
  seq integer not null,
  occurred_at text not null,
  agent text not null check (agent in ('elder', 'family', 'care', 'coach', 'medical')),
  kind text not null check (kind in ('agent', 'human', 'rule')),
  title text not null,
  detail text not null,
  primary key (case_id, id),
  unique (case_id, seq)
);

-- state.versions（StoredVersion = view + envelope，demo.ts:337-342；unshift：demo.ts:577）。
-- 全部欄位都是 digestVersion 的固定欄位順序輸入（demo.ts:360-364），所以用一般 text 欄位即可，不需要 jsonb。
-- envelope.care 只有 5 個欄位進雜湊（demo.ts:363），care_* 全為 null 代表 care 為 null（v1，demo.ts:476）。
-- 新到舊：seq desc；id 恆為 'v' || seq（demo.ts:570）。
create table record_versions (
  case_id text not null references cases (id),
  id text not null,
  seq integer not null,
  previous_id text,
  occurred_at text not null,
  actor text not null,
  description text not null,
  source_digest text not null,
  version_digest text not null,
  previous_digest text,
  care_id text,
  care_status text,
  care_report text,
  care_owner text,
  care_due text,
  primary key (case_id, id),
  unique (case_id, seq),
  check (id = ('v' || seq::text)),
  check ((previous_id is null) = (seq = 1)),
  check ((previous_id is null) = (previous_digest is null)),
  check (
    (care_id is null and care_status is null and care_report is null and care_owner is null and care_due is null)
    or (care_id is not null and care_status is not null and care_report is not null
        and care_owner is not null and care_due is not null)
  )
);
