-- 身分與家屬提醒權限由後端查核，不能透過 Supabase Data API 自行變更。
alter table public.profiles enable row level security;
alter table public.access_links enable row level security;
