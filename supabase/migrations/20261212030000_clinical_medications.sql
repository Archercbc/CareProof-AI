alter table public.case_state
  add column if not exists medications_seeded boolean not null default false;

create table if not exists public.case_medications (
  case_id text not null references public.cases(id) on delete cascade,
  id text not null,
  seq integer not null,
  name text not null,
  generic_name text not null,
  category text not null check (category in (
    'beta_blocker', 'antihypertensive', 'diuretic',
    'antidiabetic', 'anticoagulant', 'bone_joint', 'other'
  )),
  category_label text not null,
  dose text not null,
  frequency text not null,
  scheduled_times text not null,
  indication text not null,
  prescribed_by text not null,
  active boolean not null default true,
  exercise_flags text not null,
  exercise_guidance text not null,
  linked_indicators text not null,
  primary key (case_id, id),
  unique (case_id, seq)
);

create index if not exists idx_case_medications_case_seq
  on public.case_medications (case_id, seq);

create table if not exists public.medication_logs (
  case_id text not null references public.cases(id) on delete cascade,
  id text not null,
  seq integer not null,
  medication_id text not null,
  log_date text not null,
  scheduled_time text not null,
  status text not null check (status in ('taken', 'missed', 'delayed', 'unknown')),
  logged_at text,
  recorded_by text not null,
  note text,
  primary key (case_id, id),
  unique (case_id, seq),
  unique (case_id, medication_id, log_date, scheduled_time),
  foreign key (case_id, medication_id)
    references public.case_medications (case_id, id)
    on delete cascade
);

create index if not exists idx_medication_logs_case_date
  on public.medication_logs (case_id, log_date desc, seq desc);

alter table public.case_medications enable row level security;
alter table public.medication_logs enable row level security;
