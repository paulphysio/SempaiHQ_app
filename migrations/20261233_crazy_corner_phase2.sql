-- ════════════════════════════════════════════════════════════════════════
-- Crazy Corner, phase 2 (X features that need the database)
--
-- 1. Threaded replies: a reply can answer another reply (parent_comment_id —
--    in the original 2025 schema, but never added to the live table).
-- 2. Quote posts: a post can quote another post (quoted_post_id). If the
--    quoted post is deleted, the quote stays and shows "post unavailable".
-- 3. Bookmarks: private to each person, like X (only you see yours).
-- 4. "Joined <month year>" on profiles: lets everyone read users.created_at
--    (only that column; every other private column stays locked).
--
-- Mention and quote notifications are sent by push-events (deploy after this).
-- Safe to re-run. Rollback: 20261233_crazy_corner_phase2_rollback.sql
-- ════════════════════════════════════════════════════════════════════════
begin;

-- ── 1. threaded replies ───────────────────────────────────────────────────
alter table public.feed_comments
  add column if not exists parent_comment_id uuid;
do $$ begin
  alter table public.feed_comments
    add constraint feed_comments_parent_comment_id_fkey
    foreign key (parent_comment_id) references public.feed_comments(id) on delete cascade;
exception when duplicate_object then null; end $$;
create index if not exists feed_comments_parent_idx on public.feed_comments(parent_comment_id) where parent_comment_id is not null;

-- A reply can only answer a reply on the same post.
create or replace function public.feed_reply_same_post() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.parent_comment_id is not null and not exists (
    select 1 from feed_comments p where p.id = new.parent_comment_id and p.post_id = new.post_id
  ) then
    raise exception 'That reply belongs to a different post';
  end if;
  return new;
end $$;
drop trigger if exists feed_reply_same_post on public.feed_comments;
create trigger feed_reply_same_post before insert or update of parent_comment_id, post_id on public.feed_comments
  for each row execute function public.feed_reply_same_post();

-- ── 2. quote posts ───────────────────────────────────────────────────────
alter table public.feed_posts
  add column if not exists quoted_post_id uuid;
do $$ begin
  alter table public.feed_posts
    add constraint feed_posts_quoted_post_id_fkey
    foreign key (quoted_post_id) references public.feed_posts(id) on delete set null;
exception when duplicate_object then null; end $$;
create index if not exists feed_posts_quoted_idx on public.feed_posts(quoted_post_id) where quoted_post_id is not null;

-- ── 3. bookmarks (private) ───────────────────────────────────────────────
create table if not exists public.feed_bookmarks (
  user_id    uuid not null references public.users(id) on delete cascade,
  post_id    uuid not null references public.feed_posts(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, post_id)
);
create index if not exists feed_bookmarks_recent_idx on public.feed_bookmarks(user_id, created_at desc);
alter table public.feed_bookmarks enable row level security;
drop policy if exists "feed_bookmarks: own" on public.feed_bookmarks;
create policy "feed_bookmarks: own" on public.feed_bookmarks
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
revoke all on public.feed_bookmarks from anon;
grant select, insert, delete on public.feed_bookmarks to authenticated;

-- ── 4. join date readable ────────────────────────────────────────────────
grant select (created_at) on public.users to anon, authenticated;

-- ── 5. views: each signed-in person counts once per post ─────────────────
alter table public.feed_posts add column if not exists views_count integer not null default 0;
create table if not exists public.feed_post_views (
  post_id uuid not null references public.feed_posts(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  primary key (post_id, user_id)
);
alter table public.feed_post_views enable row level security;   -- no policies: only the function below writes
revoke all on public.feed_post_views from anon, authenticated;

create or replace function public.feed_saw_posts(p_ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null or p_ids is null then return; end if;
  perform set_config('feed.counting', 'on', true);
  with fresh as (
    insert into feed_post_views (post_id, user_id)
    select distinct x, me from unnest(p_ids[1:50]) x
    where exists (select 1 from feed_posts p where p.id = x and p.user_id <> me)
    on conflict do nothing
    returning post_id
  )
  update feed_posts p set views_count = p.views_count + 1 from fresh where p.id = fresh.post_id;
  perform set_config('feed.counting', 'off', true);
end $$;
revoke all on function public.feed_saw_posts(uuid[]) from public, anon;
grant execute on function public.feed_saw_posts(uuid[]) to authenticated;

-- ── 6. edit within an hour (up to 5 times), who can reply, counts locked ─
alter table public.feed_posts add column if not exists edited_at timestamptz;
alter table public.feed_posts add column if not exists edit_count integer not null default 0;
alter table public.feed_posts add column if not exists reply_policy text not null default 'everyone';
do $$ begin
  alter table public.feed_posts add constraint feed_posts_reply_policy_check
    check (reply_policy in ('everyone', 'following', 'mentioned'));
exception when duplicate_object then null; end $$;

-- People can't type their own counts (views included), and editing a post
-- only changes its words, within an hour of posting, at most 5 times.
create or replace function public.feed_guard_counts() returns trigger
language plpgsql set search_path = public, extensions as $$
begin
  if pg_trigger_depth() > 1 or coalesce(current_setting('feed.counting', true), '') = 'on' then return new; end if;
  if tg_op = 'INSERT' then
    new.likes_count := 0;
    if tg_table_name = 'feed_posts' then
      new.comments_count := 0; new.shares_count := 0; new.views_count := 0;
      new.edited_at := null; new.edit_count := 0;
    end if;
  else
    new.likes_count := old.likes_count;
    if tg_table_name = 'feed_posts' then
      new.comments_count := old.comments_count; new.shares_count := old.shares_count; new.views_count := old.views_count;
      if new.user_id is distinct from old.user_id or new.quoted_post_id is distinct from old.quoted_post_id
         or new.image_urls is distinct from old.image_urls or new.image_url is distinct from old.image_url
         or new.created_at is distinct from old.created_at then
        raise exception 'Only the words of a post can be edited';
      end if;
      if new.content is distinct from old.content then
        if not public.is_admin() then
          if now() > old.created_at + interval '1 hour' then raise exception 'Posts can be edited for 1 hour after posting'; end if;
          if old.edit_count >= 5 then raise exception 'A post can be edited 5 times'; end if;
        end if;
        new.edited_at := now();
        new.edit_count := old.edit_count + 1;
      else
        new.edited_at := old.edited_at;
        new.edit_count := old.edit_count;
      end if;
    end if;
  end if;
  return new;
end $$;

-- ── 7. pinned post (one per person, shown first on their profile) ────────
create table if not exists public.feed_pins (
  user_id   uuid primary key references public.users(id) on delete cascade,
  post_id   uuid not null references public.feed_posts(id) on delete cascade,
  pinned_at timestamptz not null default now()
);
alter table public.feed_pins enable row level security;
drop policy if exists "feed_pins: read" on public.feed_pins;
drop policy if exists "feed_pins: own" on public.feed_pins;
create policy "feed_pins: read" on public.feed_pins for select to anon, authenticated using (true);
create policy "feed_pins: own" on public.feed_pins for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid())
              and exists (select 1 from public.feed_posts p where p.id = post_id and p.user_id = (select auth.uid())));
grant select on public.feed_pins to anon;
grant select, insert, update, delete on public.feed_pins to authenticated;

-- ── 8. mute (private: hides their posts from my timelines) ───────────────
create table if not exists public.feed_mutes (
  user_id  uuid not null references public.users(id) on delete cascade,
  muted_id uuid not null references public.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, muted_id),
  check (user_id <> muted_id)
);
alter table public.feed_mutes enable row level security;
drop policy if exists "feed_mutes: own" on public.feed_mutes;
create policy "feed_mutes: own" on public.feed_mutes for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.feed_mutes from anon;
grant select, insert, delete on public.feed_mutes to authenticated;

-- ── 9. who may reply: the post's setting, and blocks (chat_blocks is the
--      app's one block list: blocking someone in chat or Crazy Corner is the same)
create or replace function public.feed_can_reply() returns trigger
language plpgsql security definer set search_path = public as $$
declare p record; who text; mentioned boolean;
begin
  select user_id, reply_policy, content into p from feed_posts where id = new.post_id;
  if p.user_id is null or p.user_id = new.user_id then return new; end if;
  if exists (select 1 from chat_blocks b where b.user_id = p.user_id and b.blocked_id = new.user_id) then
    raise exception 'You can''t reply to this post';
  end if;
  if coalesce(p.reply_policy, 'everyone') = 'everyone' then return new; end if;
  -- As on X: anyone the post @mentions can always reply.
  select name into who from users where id = new.user_id;
  mentioned := who is not null
    and lower(coalesce(p.content, '')) ~ ('(^|[^a-z0-9_])@' || regexp_replace(lower(who), '([^a-z0-9_])', '\\\1', 'g') || '($|[^a-z0-9_])');
  if mentioned then return new; end if;
  if p.reply_policy = 'following' and exists (
    select 1 from feed_follows f where f.follower_id = p.user_id and f.following_id = new.user_id
  ) then
    return new;
  end if;
  raise exception '%', case p.reply_policy
    when 'following' then 'Only people this account follows or mentioned can reply'
    else 'Only people mentioned in this post can reply' end;
end $$;
drop trigger if exists feed_can_reply on public.feed_comments;
create trigger feed_can_reply before insert on public.feed_comments
  for each row execute function public.feed_can_reply();

-- ── 10. reports: chat_reports takes post / reply reports too ─────────────
alter table public.chat_reports drop constraint if exists chat_reports_scope_check;
alter table public.chat_reports add constraint chat_reports_scope_check
  check (scope in ('dm', 'group', 'post', 'reply'));

-- ── 11. reposts tell the post's author (push-events) ─────────────────────
drop trigger if exists push_event_ins on public.feed_shares;
create trigger push_event_ins after insert on public.feed_shares
  for each row execute function public.push_event();

commit;

-- Check (run after):
--   select column_name from information_schema.columns
--    where table_name in ('feed_comments','feed_posts') and column_name in ('parent_comment_id','quoted_post_id');
--   select policyname from pg_policies where tablename = 'feed_bookmarks';
