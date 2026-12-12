create table care_handoffs (
  case_id text not null references cases(id) on delete cascade,
  id uuid not null,
  author_id text not null references profiles(id),
  author_name text not null,
  saved_at text not null,
  note text not null check (char_length(btrim(note)) between 1 and 3000),
  primary key (case_id, id)
);

create index care_handoffs_case_saved_at on care_handoffs (case_id, saved_at desc, id desc);
alter table care_handoffs enable row level security;
