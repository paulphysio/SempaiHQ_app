-- Admin dashboard: online now, new and monthly-active readers (reader-actions: ping, admin_stats).
-- Safe to run more than once. Only the server (service key) writes last_seen_at.

-- Join date: add it if this table never had one, filled from the sign-up date.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'users' and column_name = 'created_at'
  ) then
    alter table public.users add column created_at timestamptz;
    update public.users u set created_at = a.created_at from auth.users a where a.id = u.id;
    update public.users set created_at = now() where created_at is null;
    alter table public.users alter column created_at set default now();
  end if;
end $$;

-- Last time the app said "I'm here" (every ~2 minutes while open).
alter table public.users add column if not exists last_seen_at timestamptz;

-- Day one: start from each account's last sign-in so "monthly active" isn't empty.
update public.users u
   set last_seen_at = a.last_sign_in_at
  from auth.users a
 where a.id = u.id and u.last_seen_at is null and a.last_sign_in_at is not null;

create index if not exists users_last_seen_at_idx on public.users (last_seen_at desc);
create index if not exists users_created_at_idx on public.users (created_at desc);
