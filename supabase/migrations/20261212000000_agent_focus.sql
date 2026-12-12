create table public.agent_focus_preferences (
  case_id text not null references public.cases (id) on delete cascade,
  account_id text not null references public.profiles (id) on delete cascade,
  auth_user_id uuid not null,
  role text not null check (role in ('elder', 'family', 'care', 'coach', 'medical')),
  topics text[] not null check (cardinality(topics) between 1 and 4),
  primary key (case_id, account_id)
);

alter table public.agent_focus_preferences enable row level security;

create function public.clear_agent_focus_on_identity_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  delete from public.agent_focus_preferences where account_id = old.id;
  return new;
end;
$$;

create trigger clear_agent_focus_on_identity_change
  after update of auth_user_id, role on public.profiles
  for each row
  when (old.auth_user_id is distinct from new.auth_user_id or old.role is distinct from new.role)
  execute function public.clear_agent_focus_on_identity_change();
