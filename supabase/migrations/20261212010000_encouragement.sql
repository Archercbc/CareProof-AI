create table careproof_notify.encouragement_rules (
  case_id text primary key references cases (id) on delete cascade,
  enabled boolean not null,
  min_weekly_sessions integer not null check (min_weekly_sessions between 1 and 70),
  max_weekly_minutes integer not null check (max_weekly_minutes between 1 and 10080),
  configured_by text not null references profiles (id) on delete cascade,
  configured_auth_user_id uuid not null,
  configured_auth_created_us bigint not null,
  configured_link_id text not null,
  configured_at timestamptz not null
);

create table careproof_notify.encouragement_events (
  case_id text not null references cases (id) on delete cascade,
  week_start date not null,
  kind text not null check (kind in ('encouragement', 'below-plan', 'above-plan')),
  created_at timestamptz not null,
  message text not null,
  recipient_auth_user_id uuid,
  recipient_auth_created_us bigint,
  primary key (case_id, week_start, kind),
  check (
    (kind = 'encouragement' and recipient_auth_user_id is not null and recipient_auth_created_us is not null)
    or (kind <> 'encouragement' and recipient_auth_user_id is null and recipient_auth_created_us is null)
  )
);

alter table careproof_notify.encouragement_rules enable row level security;
alter table careproof_notify.encouragement_events enable row level security;
