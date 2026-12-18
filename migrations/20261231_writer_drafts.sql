-- Writer drafts saved to the writer's account, so a half-written chapter follows
-- them to any phone or the web. Readers never see these: drafts are owner-only.
create table if not exists public.writer_drafts (
  user_id     uuid not null references public.users(id) on delete cascade,
  draft_key   text not null check (length(draft_key) between 1 and 120),
  novel_id    uuid references public.novels(id) on delete cascade,
  chapter_index int,
  title       text not null default '' check (length(title) <= 500),
  content     text not null default '' check (length(content) <= 1000000),
  updated_at  timestamptz not null default now(),
  primary key (user_id, draft_key)
);
create index if not exists writer_drafts_novel_id_idx on public.writer_drafts (novel_id);

alter table public.writer_drafts enable row level security;
revoke all on public.writer_drafts from anon;
grant select, insert, update, delete on public.writer_drafts to authenticated;

create policy "writer_drafts: own" on public.writer_drafts
  for all to authenticated
  using (user_id in (select public.my_account_ids()))
  with check (user_id in (select public.my_account_ids()));
