-- ════════════════════════════════════════════════════════════════════════
-- Profile badges: the (up to 5) badges a person picked to show first on their
-- profile. Keys are the ids reader-actions → my_badges returns ("sub-…",
-- "pioneer-…", or a user_badges id). Written only by reader-actions
-- (set_featured_badges), which checks the person owns each badge.
-- Safe to re-run.
-- ════════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.profile_featured_badges (
  user_id     uuid primary key references public.users(id) on delete cascade,
  badge_keys  text[] not null default '{}',
  updated_at  timestamptz not null default now(),
  constraint profile_featured_badges_max5 check (coalesce(array_length(badge_keys, 1), 0) <= 5)
);

alter table public.profile_featured_badges enable row level security;
drop policy if exists "featured badges: read" on public.profile_featured_badges;
create policy "featured badges: read" on public.profile_featured_badges for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.profile_featured_badges from anon, authenticated;
grant select on public.profile_featured_badges to anon, authenticated;
grant all on public.profile_featured_badges to service_role;

commit;
