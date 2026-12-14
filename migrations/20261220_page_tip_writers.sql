-- ════════════════════════════════════════════════════════════════════════
-- Chapter tip jar: which writers get a tip jar on their chapter pages.
-- Everyone else keeps tips on their profile only. Each chapter's jar fills
-- to $100 (tips are money_events rows, event_type 'chapter_tip').
-- The app reads this list; only the server / SQL editor can change it.
-- Safe to re-run.
-- ════════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.page_tip_writers (
  user_id    uuid primary key references public.users(id) on delete cascade,
  added_at   timestamptz not null default now()
);

alter table public.page_tip_writers enable row level security;
drop policy if exists "page tip writers: read" on public.page_tip_writers;
create policy "page tip writers: read" on public.page_tip_writers for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.page_tip_writers from anon, authenticated;
grant select on public.page_tip_writers to anon, authenticated;
grant all on public.page_tip_writers to service_role;

-- chapter_tip rows are found by chapter
create index if not exists idx_money_events_chapter_tip
  on public.money_events ((meta->>'chapter'))
  where event_type = 'chapter_tip';

commit;

-- ── Turn it on for a writer ───────────────────────────────────────────────
-- 1) find the account:
--    select id, name, wallet_address from public.users where name ilike '%sempai%';
-- 2) add it:
--    insert into public.page_tip_writers (user_id) values ('<user id>') on conflict do nothing;
-- Turn it off:  delete from public.page_tip_writers where user_id = '<user id>';
