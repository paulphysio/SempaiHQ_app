-- ════════════════════════════════════════════════════════════════════════
-- Writers' held earnings.
--
-- When a reader pays for a chapter but the writer has no token account for
-- that coin yet (a new writer, or a writer who moved to a new wallet) and the
-- reader chose not to open it for them, the writer's 70% goes to the SempaiHQ
-- treasury instead. unlock-chapter records each such share here so it can be
-- paid out to the writer later — nothing is forgotten.
-- Safe to run more than once.
-- ════════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.writer_held_earnings (
  id              uuid primary key default gen_random_uuid(),
  author_id       uuid not null,                 -- the writer's account (users.id)
  author_wallet   text,                          -- their wallet at the time of the payment
  currency        text not null,                 -- SMP | USDC | SOL | SKR
  amount_raw      numeric(78,0) not null,        -- base units of the writer's share
  decimals        int not null default 6,
  payment_signature text not null unique,        -- the reader's payment
  novel_id        uuid,
  chapter_number  int,
  reader_wallet   text,
  status          text not null default 'held' check (status in ('held', 'paid')),
  paid_signature  text,
  paid_at         timestamptz,
  created_at      timestamptz not null default now()
);
create index if not exists writer_held_earnings_author_idx on public.writer_held_earnings (author_id, status);

alter table public.writer_held_earnings enable row level security;
revoke all on public.writer_held_earnings from anon, authenticated;
-- Writers may see their own held earnings (read only); only the server writes.
drop policy if exists writer_held_earnings_own_read on public.writer_held_earnings;
create policy writer_held_earnings_own_read on public.writer_held_earnings
  for select to authenticated using (author_id = auth.uid());
grant select on public.writer_held_earnings to authenticated;

commit;
