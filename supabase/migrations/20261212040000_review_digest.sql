alter table reviews
  add column if not exists version_digest text not null default '',
  add column if not exists session_count integer not null default 0,
  add column if not exists med_log_count integer not null default 0;

update reviews r
set
  version_digest = coalesce((
    select v.version_digest
    from record_versions v
    where v.case_id = r.case_id and v.id = r.version_id
  ), ''),
  session_count = (
    select count(*)::integer
    from exercise_sessions s
    where s.case_id = r.case_id
  ),
  med_log_count = (
    select count(*)::integer
    from medication_logs m
    where m.case_id = r.case_id
  )
where r.version_digest = '';
