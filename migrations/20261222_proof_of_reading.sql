-- ════════════════════════════════════════════════════════════════════════
-- Proof of reading: points (and the reading time on profiles) only for real reading.
--
-- Before: the app said "I read chapter X" after 20 seconds on a page, and anyone could
-- call record_chapter_read directly with any chapter key — 10,000 points a day, which
-- turn into SMP every 10 days. The profile timer counted from opening a chapter to
-- closing it, phone asleep or not, and the app wrote that number itself.
--
-- Now:
--   1. A reading ticket is handed out only by the function that serves the chapter
--      (chapter-text for novels, manga-chapter-pages for manga) — so only for chapters the
--      reader can really open (free, paid, unlocked, subscribed). The server counts the
--      chapter's words / pages and sets the minimum reading time from them.
--   2. While the reader is actively reading (app open, on the chapter, scrolled or turned a
--      page in the last 90s) the app sends a beat every 15s with how far down they are.
--      The SERVER clock decides the time: each beat earns at most 20s, beats closer than
--      8s apart earn nothing, so time can't be sent faster than it passes.
--   3. The chapter is proven read once: active time ≥ the minimum, they reached the end
--      (90%+), and they got there in steps (not one jump). Then — first time only, max 100
--      chapters a day, never on your own work — 100 points.
--   4. Profile reading time = verified active seconds (max 2h per chapter visit, 16h a day).
--      Older sessions still count, each capped at 20 minutes (they included idle time).
--
-- Deploy order: run this, deploy chapter-text + manga-chapter-pages, then the OTA.
-- Safe to re-run.
-- ════════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.read_tickets (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null,
  content_type   text not null check (content_type in ('novel', 'manga')),
  content_id     uuid not null,
  chapter_key    text not null,
  units          integer not null default 0,     -- words (novel) or pages (manga)
  min_seconds    integer not null,
  earns          boolean not null default true,  -- false when reading your own work
  started_at     timestamptz not null default now(),
  last_beat_at   timestamptz,
  active_seconds integer not null default 0,
  max_progress   real not null default 0,
  steps          integer not null default 0,     -- beats that moved further down the chapter
  beats          integer not null default 0,
  proven_at      timestamptz,
  points         integer not null default 0
);
create index if not exists read_tickets_user_time on public.read_tickets (user_id, started_at desc);
create index if not exists read_tickets_open on public.read_tickets (user_id, content_type, content_id, chapter_key, started_at desc);

alter table public.read_tickets enable row level security;
revoke all on public.read_tickets from anon, authenticated;
grant all on public.read_tickets to service_role;

-- The signed-in reader's users.id (same rule as record_chapter_read).
create or replace function public.reader_me()
returns uuid
language plpgsql stable security definer set search_path = public as $$
declare me uuid;
begin
  if auth.uid() is null then return null; end if;
  select id into me from users where id = auth.uid();
  if me is null then me := public.my_user_id_by_email(); end if;
  return me;
end $$;
revoke all on function public.reader_me() from public, anon, authenticated;

-- ── 1. ticket (service role only: called by chapter-text / manga-chapter-pages) ──
-- Reuses this reader's open ticket for the same chapter from the last 8 hours, so
-- reopening a chapter carries on where they were.
create or replace function public.issue_read_ticket(
  p_user uuid, p_type text, p_content uuid, p_chapter text, p_units integer, p_earns boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t read_tickets%rowtype;
  mins integer;
  done boolean;
begin
  if p_user is null or p_type not in ('novel', 'manga') or p_content is null or coalesce(p_chapter, '') = '' then
    return jsonb_build_object('ok', false, 'reason', 'bad_request');
  end if;
  mins := case
    when p_type = 'novel' then least(900, greatest(20, round(coalesce(p_units, 0) * 60.0 / 450)))  -- 450 words a minute
    else least(240, greatest(15, coalesce(p_units, 0) * 4))                                         -- 4 seconds a page
  end;
  done := exists (select 1 from chapter_reads
                  where user_id = p_user and content_type = p_type and content_id = p_content and chapter_key = left(p_chapter, 80));

  select * into t from read_tickets
  where user_id = p_user and content_type = p_type and content_id = p_content and chapter_key = left(p_chapter, 80)
    and started_at > now() - interval '8 hours' and active_seconds < 7200
  order by started_at desc limit 1;

  if not found then
    insert into read_tickets (user_id, content_type, content_id, chapter_key, units, min_seconds, earns)
    values (p_user, p_type, p_content, left(p_chapter, 80), greatest(0, coalesce(p_units, 0)), mins, coalesce(p_earns, true))
    returning * into t;
  end if;

  return jsonb_build_object(
    'ok', true, 'id', t.id, 'minSeconds', t.min_seconds, 'activeSeconds', t.active_seconds,
    'progress', t.max_progress, 'proven', t.proven_at is not null,
    'earns', t.earns and not done, 'alreadyRead', done);
end $$;
revoke all on function public.issue_read_ticket(uuid, text, uuid, text, integer, boolean) from public, anon, authenticated;
grant execute on function public.issue_read_ticket(uuid, text, uuid, text, integer, boolean) to service_role;

-- ── 2. beat (the app, every ~15s while actively reading) ──────────────────────
create or replace function public.read_beat(p_ticket uuid, p_progress real)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.reader_me();
  t read_tickets%rowtype;
  gap numeric;
  credit integer := 0;
  today_secs bigint;
  prog real := greatest(0, least(1, coalesce(p_progress, 0)));
  need_steps integer;
  inserted integer;
  today_count integer;
  pts integer := 0;
  just_proven boolean := false;
begin
  if me is null then return jsonb_build_object('ok', false, 'reason', 'not_signed_in'); end if;
  select * into t from read_tickets where id = p_ticket for update;
  if not found or t.user_id <> me then return jsonb_build_object('ok', false, 'reason', 'no_ticket'); end if;
  if t.started_at < now() - interval '8 hours' then return jsonb_build_object('ok', false, 'reason', 'expired'); end if;

  gap := extract(epoch from now() - coalesce(t.last_beat_at, t.started_at));
  if gap >= 8 then
    credit := least(20, floor(gap))::integer;
    credit := least(credit, greatest(0, 7200 - t.active_seconds));                     -- 2h per visit
    select coalesce(sum(active_seconds), 0) into today_secs from read_tickets
    where user_id = me and started_at > now() - interval '24 hours';
    credit := least(credit, greatest(0, 57600 - today_secs)::integer);                 -- 16h a day

    update read_tickets set
      last_beat_at   = now(),
      beats          = beats + 1,
      active_seconds = active_seconds + credit,
      steps          = steps + case when prog >= max_progress + 0.02 then 1 else 0 end,
      max_progress   = greatest(max_progress, prog)
    where id = t.id
    returning * into t;
  end if;

  need_steps := case
    when t.content_type = 'novel' and t.units >= 600 then 3
    when t.content_type = 'manga' and t.units >= 5 then 3
    else 1 end;

  if t.proven_at is null and t.active_seconds >= t.min_seconds and t.max_progress >= 0.9 and t.steps >= need_steps then
    just_proven := true;
    if t.earns then
      insert into chapter_reads (user_id, content_type, content_id, chapter_key)
      values (me, t.content_type, t.content_id, t.chapter_key)
      on conflict do nothing;
      get diagnostics inserted = row_count;
      if inserted > 0 then
        select count(*) into today_count from chapter_reads
        where user_id = me and read_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
        if today_count <= 100 and public.award_points(me, 100, 'chapter_read',
             t.content_type || ':' || t.content_id || ':' || t.chapter_key || ':' || me) then
          pts := 100;
        end if;
      end if;
    end if;
    if t.content_type = 'manga' then
      perform public.count_manga_reader(me, t.content_id);
    end if;
    update read_tickets set proven_at = now(), points = pts where id = t.id returning * into t;
  end if;

  return jsonb_build_object(
    'ok', true, 'activeSeconds', t.active_seconds, 'minSeconds', t.min_seconds,
    'progress', t.max_progress, 'proven', t.proven_at is not null,
    'justProven', just_proven, 'points', pts, 'credited', credit);
end $$;
revoke all on function public.read_beat(uuid, real) from public, anon;
grant execute on function public.read_beat(uuid, real) to authenticated;

-- ── 3. the old "I read it" call no longer gives points ───────────────────────
-- (Kept so old app copies don't error; it still counts a manga's reader once.)
create or replace function public.record_chapter_read(p_content_type text, p_content_id uuid, p_chapter_key text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare me uuid := public.reader_me();
begin
  if me is null then return jsonb_build_object('ok', false, 'reason', 'not_signed_in'); end if;
  if p_content_type = 'manga' and exists (select 1 from manga where id = p_content_id) then
    perform public.count_manga_reader(me, p_content_id);
  end if;
  return jsonb_build_object('ok', true, 'new', false, 'points', 0);
end $$;
revoke all on function public.record_chapter_read(text, uuid, text) from public, anon;
grant execute on function public.record_chapter_read(text, uuid, text) to authenticated;

-- The app wrote its own reading times here; it can't any more (history stays readable).
revoke insert, update, delete on public.reading_time_sessions from anon, authenticated;

-- ── 4. profile reading time (anyone's profile; security definer so it works for others) ──
drop function if exists public.get_user_reading_time(uuid);
create or replace function public.get_user_reading_time(p_user_id uuid)
returns table (total_seconds bigint, total_chapters integer, total_novels integer, last_read_at timestamptz)
language sql stable security definer set search_path = public as $$
  with verified as (
    select coalesce(sum(active_seconds), 0)::bigint s, max(last_beat_at) last_at
    from read_tickets where user_id = p_user_id
  ), legacy as (
    select coalesce(sum(least(coalesce(duration_seconds, 0), 1200)), 0)::bigint s, max(ended_at) last_at
    from reading_time_sessions
    where user_id = p_user_id and is_active = false and started_at < timestamptz '2026-12-16 00:00+01'
  ), chapters as (
    select content_type, content_id::text cid, chapter_key from chapter_reads where user_id = p_user_id
    union
    select 'novel', novel_id::text, chapter_id::text from reading_time_sessions
    where user_id = p_user_id and is_active = false and started_at < timestamptz '2026-12-16 00:00+01'
  )
  select
    (select s from verified) + (select s from legacy),
    (select count(*)::integer from chapters),
    (select count(distinct (content_type, cid))::integer from chapters),
    greatest((select last_at from verified), (select last_at from legacy));
$$;
grant execute on function public.get_user_reading_time(uuid) to anon, authenticated;

commit;
notify pgrst, 'reload schema';

-- Rollback:
--   re-run migrations/20261217_manga_view_count.sql (record_chapter_read) and
--   migrations/20261115_fix_get_user_reading_time.sql; then
--   grant insert, update, delete on public.reading_time_sessions to authenticated;
--   drop function public.read_beat(uuid, real); drop function public.issue_read_ticket(uuid, text, uuid, text, integer, boolean);
--   drop function public.reader_me(); drop table public.read_tickets;
