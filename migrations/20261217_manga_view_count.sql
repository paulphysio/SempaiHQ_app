-- ════════════════════════════════════════════════════════════════════════
-- MANGA / WEBCOMIC EYE COUNT
--
-- Before: a manga's eye count (manga.viewers_count) went up only when a
-- signed-in reader stayed 20 s inside a chapter — so it barely moved
-- ("Sweethearts" showed 1). Novels count a reader as soon as they open the
-- title's page.
--
-- Now manga count the same way as novels: once per signed-in reader, when
-- they open the manga's page (record_title_view) OR read a chapter
-- (record_chapter_read, for app versions that don't call the new function).
-- One shared marker table (title_views) makes sure nobody is counted twice.
--
-- The reader is also added to manga_interactions (nothing wrote to it), which
-- is the list "new chapter" notifications go to — so manga readers now hear
-- about new chapters.
--
-- Existing counts are rebuilt from the readers the database already knows
-- (chapter reads, reading positions, manga_interactions), never lowered.
-- Safe to re-run.
-- ════════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.title_views (
  content_type text not null check (content_type in ('novel', 'manga')),
  content_id   uuid not null,
  user_id      uuid not null,
  created_at   timestamptz not null default now(),
  primary key (content_type, content_id, user_id)
);
alter table public.title_views enable row level security;
revoke all on public.title_views from anon, authenticated;

-- Count `p_user` once for a manga. Returns true the first time.
create or replace function public.count_manga_reader(p_user uuid, p_manga uuid)
returns boolean
language plpgsql security definer set search_path = public as $$
declare n integer := 0;
begin
  if p_user is null or p_manga is null then return false; end if;
  insert into title_views (content_type, content_id, user_id) values ('manga', p_manga, p_user)
  on conflict do nothing;
  get diagnostics n = row_count;
  if n = 0 then return false; end if;
  update manga set viewers_count = coalesce(viewers_count, 0) + 1 where id = p_manga;
  -- readers of this title → "new chapter" notifications (best effort: never blocks the count)
  begin
    if not exists (select 1 from manga_interactions where manga_id = p_manga and user_id = p_user) then
      insert into manga_interactions (manga_id, user_id, last_read_at) values (p_manga, p_user, now());
    end if;
  exception when others then
    raise warning 'count_manga_reader: manga_interactions: %', sqlerrm;
  end;
  return true;
end $$;
revoke all on function public.count_manga_reader(uuid, uuid) from public, anon, authenticated;

-- Called by the manga page when a signed-in reader opens it.
create or replace function public.record_title_view(p_content_type text, p_content_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare me uuid; counted boolean := false;
begin
  if auth.uid() is null then return jsonb_build_object('ok', false, 'reason', 'not_signed_in'); end if;
  if p_content_type <> 'manga' or p_content_id is null then
    return jsonb_build_object('ok', false, 'reason', 'bad_request');
  end if;
  if not exists (select 1 from manga where id = p_content_id) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  select id into me from users where id = auth.uid();
  if me is null then me := public.my_user_id_by_email(); end if;
  if me is null then return jsonb_build_object('ok', false, 'reason', 'no_profile'); end if;
  counted := public.count_manga_reader(me, p_content_id);
  return jsonb_build_object('ok', true, 'counted', counted);
end $$;
revoke all on function public.record_title_view(text, uuid) from public, anon;
grant execute on function public.record_title_view(text, uuid) to authenticated;

-- record_chapter_read (migrations/20261130_points_ledger.sql), with its manga
-- read count going through the same once-per-reader marker.
create or replace function public.record_chapter_read(p_content_type text, p_content_id uuid, p_chapter_key text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  me uuid;
  today_count integer;
  awarded boolean := false;
  inserted integer;
begin
  if auth.uid() is null then return jsonb_build_object('ok', false, 'reason', 'not_signed_in'); end if;
  if p_content_type not in ('novel', 'manga') or p_content_id is null or coalesce(p_chapter_key, '') = '' then
    return jsonb_build_object('ok', false, 'reason', 'bad_request');
  end if;
  select id into me from users where id = auth.uid();
  if me is null then me := public.my_user_id_by_email(); end if;
  if me is null then return jsonb_build_object('ok', false, 'reason', 'no_profile'); end if;

  if p_content_type = 'novel' and not exists (select 1 from novels where id = p_content_id) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if p_content_type = 'manga' and not exists (select 1 from manga where id = p_content_id) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- eye count: once per reader per manga (also counted when they open the page)
  if p_content_type = 'manga' then
    perform public.count_manga_reader(me, p_content_id);
  end if;

  insert into chapter_reads (user_id, content_type, content_id, chapter_key)
  values (me, p_content_type, p_content_id, left(p_chapter_key, 80))
  on conflict do nothing;
  get diagnostics inserted = row_count;
  if inserted = 0 then return jsonb_build_object('ok', true, 'new', false); end if;

  select count(*) into today_count from chapter_reads
  where user_id = me and read_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  if today_count <= 100 then
    awarded := public.award_points(me, 100, 'chapter_read',
      p_content_type || ':' || p_content_id || ':' || left(p_chapter_key, 80) || ':' || me);
  end if;
  return jsonb_build_object('ok', true, 'new', true, 'points', case when awarded then 100 else 0 end);
end $$;
revoke all on function public.record_chapter_read(text, uuid, text) from public, anon;
grant execute on function public.record_chapter_read(text, uuid, text) to authenticated;

-- ── rebuild: everyone already known to have read each manga ─────────────────
insert into public.title_views (content_type, content_id, user_id)
select 'manga', content_id, user_id from public.chapter_reads where content_type = 'manga'
on conflict do nothing;

do $$
begin
  if to_regclass('public.reading_progress') is not null then
    insert into public.title_views (content_type, content_id, user_id)
    select 'manga', rp.content_id, rp.user_id
    from public.reading_progress rp
    join public.manga m on m.id = rp.content_id
    where rp.content_type = 'manga' and rp.user_id is not null
    on conflict do nothing;
  end if;
  if to_regclass('public.manga_interactions') is not null then
    insert into public.title_views (content_type, content_id, user_id)
    select 'manga', mi.manga_id, mi.user_id
    from public.manga_interactions mi
    join public.manga m on m.id = mi.manga_id
    where mi.user_id is not null
    on conflict do nothing;
  end if;
end $$;

-- known readers → manga_interactions too, so they hear about new chapters
do $$
begin
  insert into public.manga_interactions (manga_id, user_id, last_read_at)
  select tv.content_id, tv.user_id, now()
  from public.title_views tv
  where tv.content_type = 'manga'
    and not exists (select 1 from public.manga_interactions mi where mi.manga_id = tv.content_id and mi.user_id = tv.user_id);
exception when others then
  raise warning 'manga_interactions backfill skipped: %', sqlerrm;
end $$;

-- never lower a count: keep whichever is bigger
update public.manga m
set viewers_count = greatest(coalesce(m.viewers_count, 0), v.readers)
from (select content_id, count(*)::int readers from public.title_views where content_type = 'manga' group by content_id) v
where v.content_id = m.id and v.readers > coalesce(m.viewers_count, 0);

commit;

-- Rollback: re-run migrations/20261130_points_ledger.sql's record_chapter_read, then
--   drop function public.record_title_view(text, uuid);
--   drop function public.count_manga_reader(uuid, uuid);
--   drop table public.title_views;
