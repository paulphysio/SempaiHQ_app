-- ════════════════════════════════════════════════════════════════════════
-- Chat, WhatsApp-style.
--   · Media leaves the database. Photos, files, and later voice notes and
--     videos, go to a PRIVATE bucket (chat-files). They are opened through
--     short-lived signed links, and each phone keeps its own copy.
--       private chat: deleted from the server once the recipient's phone has
--                     saved it (or after 30 days if it never does)
--       Community:    deleted after 14 days
--     Only a tiny blurred preview (~1 KB) stays in the row, so old messages
--     show "no longer available" over a blur instead of a broken picture.
--   · Ticks: sent ✓ / delivered ✓✓ / read ✓✓ (delivered_at).
--   · Delete for everyone leaves "This message was deleted"; delete for me
--     hides it only for you (chat_hidden).
--   · Starred messages, one pinned message per chat, per-chat mute / archive /
--     pin, blocking, reporting, polls, link previews, @mentions,
--     disappearing messages in private chats, "last seen".
-- Safe to re-run.
-- ════════════════════════════════════════════════════════════════════════
begin;

-- ── new message fields (both tables) ─────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['private_messages', 'messages'] loop
    execute format('alter table public.%I add column if not exists media_type text', t);        -- image | gif | file | video | voice
    execute format('alter table public.%I add column if not exists media_path text', t);        -- chat-files object, null once removed
    execute format('alter table public.%I add column if not exists media_thumb text', t);       -- tiny blurred data: URI
    execute format('alter table public.%I add column if not exists media_meta jsonb', t);       -- { w, h, size, name, mime, duration }
    execute format('alter table public.%I add column if not exists media_expires_at timestamptz', t);
    execute format('alter table public.%I add column if not exists media_gone_at timestamptz', t);
    execute format('alter table public.%I add column if not exists deleted_at timestamptz', t);
    execute format('alter table public.%I add column if not exists link_preview jsonb', t);
    execute format('alter table public.%I add column if not exists poll jsonb', t);             -- { question, options: [..], multi }
    execute format('alter table public.%I add column if not exists forwarded boolean not null default false', t);
    begin
      execute format('alter table public.%I alter column content drop not null', t);
    exception when others then null;
    end;
  end loop;
end $$;
alter table public.messages add column if not exists mentions uuid[];
alter table public.private_messages add column if not exists delivered_at timestamptz;
alter table public.private_messages add column if not exists media_received_at timestamptz;
alter table public.private_messages add column if not exists expires_at timestamptz; -- disappearing messages

create index if not exists private_messages_media_idx on public.private_messages (media_gone_at) where media_path is not null;
create index if not exists messages_media_idx on public.messages (media_gone_at) where media_path is not null;
create index if not exists private_messages_expires_idx on public.private_messages (expires_at) where expires_at is not null;
create index if not exists private_messages_undelivered_idx on public.private_messages (recipient_id) where delivered_at is null;

-- "a:b" with the two account ids in order: the key of a private chat
create or replace function public.chat_pair_key(a uuid, b uuid) returns text
language sql immutable as $$ select least(a::text collate "C", b::text collate "C") || ':' || greatest(a::text collate "C", b::text collate "C") $$;

-- is the signed-in person in this chat? ('group' = everyone signed in)
create or replace function public.chat_in(p_key text) returns boolean
language sql stable as $$
  select auth.uid() is not null and (p_key = 'group' or auth.uid()::text = any(string_to_array(p_key, ':')))
$$;

create or replace function public.chat_is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select "isSuperuser" from users where id = auth.uid()), false)
$$;
revoke all on function public.chat_is_admin() from public, anon;
grant execute on function public.chat_is_admin() to authenticated;

-- ── per-chat settings ────────────────────────────────────────────────────
-- Disappearing messages for a private chat (either person can set it)
create table if not exists public.chat_dm_settings (
  chat_key text primary key,
  disappear_seconds integer check (disappear_seconds is null or disappear_seconds in (86400, 604800, 7776000)),
  set_by uuid default auth.uid(),
  updated_at timestamptz not null default now()
);
alter table public.chat_dm_settings enable row level security;
drop policy if exists "dm settings: members" on public.chat_dm_settings;
create policy "dm settings: members" on public.chat_dm_settings for all to authenticated
  using (public.chat_in(chat_key) and chat_key <> 'group')
  with check (public.chat_in(chat_key) and chat_key <> 'group' and set_by = auth.uid());
revoke all on public.chat_dm_settings from anon;
grant select, insert, update, delete on public.chat_dm_settings to authenticated;

-- My own mute / archive / pin per chat
create table if not exists public.chat_prefs (
  user_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  chat_key text not null,
  muted_until timestamptz,
  archived boolean not null default false,
  pinned_at timestamptz,
  primary key (user_id, chat_key)
);
alter table public.chat_prefs enable row level security;
drop policy if exists "chat prefs: mine" on public.chat_prefs;
create policy "chat prefs: mine" on public.chat_prefs for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.chat_prefs from anon;
grant select, insert, update, delete on public.chat_prefs to authenticated;

-- People I've blocked: they can't message me, and I don't see them in Community
create table if not exists public.chat_blocks (
  user_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  blocked_id uuid not null references public.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, blocked_id),
  check (user_id <> blocked_id)
);
alter table public.chat_blocks enable row level security;
drop policy if exists "chat blocks: mine" on public.chat_blocks;
create policy "chat blocks: mine" on public.chat_blocks for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.chat_blocks from anon;
grant select, insert, delete on public.chat_blocks to authenticated;

-- Reports (read by admins in the dashboard / SQL)
create table if not exists public.chat_reports (
  id bigserial primary key,
  reporter_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  scope text not null check (scope in ('dm', 'group')),
  message_id text,
  reported_user uuid references public.users(id) on delete set null,
  reason text check (char_length(reason) <= 500),
  content_snapshot text,
  created_at timestamptz not null default now()
);
alter table public.chat_reports enable row level security;
drop policy if exists "chat reports: file my own" on public.chat_reports;
drop policy if exists "chat reports: admins read" on public.chat_reports;
create policy "chat reports: file my own" on public.chat_reports for insert to authenticated
  with check (reporter_id = auth.uid());
create policy "chat reports: admins read" on public.chat_reports for select to authenticated
  using (public.chat_is_admin());
revoke all on public.chat_reports from anon;
grant select, insert on public.chat_reports to authenticated;
grant usage on sequence public.chat_reports_id_seq to authenticated;

-- Starred (my own bookmarks) and hidden ("delete for me")
create table if not exists public.chat_stars (
  user_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  scope text not null check (scope in ('dm', 'group')),
  message_id text not null,
  chat_key text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, scope, message_id)
);
create table if not exists public.chat_hidden (
  user_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  scope text not null check (scope in ('dm', 'group')),
  message_id text not null,
  chat_key text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, scope, message_id)
);
create index if not exists chat_stars_key_idx on public.chat_stars (user_id, chat_key);
create index if not exists chat_hidden_key_idx on public.chat_hidden (user_id, chat_key);
alter table public.chat_stars enable row level security;
alter table public.chat_hidden enable row level security;
drop policy if exists "chat stars: mine" on public.chat_stars;
drop policy if exists "chat hidden: mine" on public.chat_hidden;
create policy "chat stars: mine" on public.chat_stars for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.chat_in(chat_key));
create policy "chat hidden: mine" on public.chat_hidden for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.chat_in(chat_key));
revoke all on public.chat_stars, public.chat_hidden from anon;
grant select, insert, delete on public.chat_stars, public.chat_hidden to authenticated;

-- One pinned message per chat. Private chat: either person. Community: admins.
create table if not exists public.chat_pins (
  chat_key text primary key,
  scope text not null check (scope in ('dm', 'group')),
  message_id text not null,
  pinned_by uuid not null default auth.uid() references public.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.chat_pins enable row level security;
drop policy if exists "chat pins: see" on public.chat_pins;
drop policy if exists "chat pins: set" on public.chat_pins;
create policy "chat pins: see" on public.chat_pins for select to authenticated using (public.chat_in(chat_key));
create policy "chat pins: set" on public.chat_pins for all to authenticated
  using (public.chat_in(chat_key) and (chat_key <> 'group' or public.chat_is_admin()))
  with check (public.chat_in(chat_key) and (chat_key <> 'group' or public.chat_is_admin())
              and pinned_by = auth.uid() and scope = case when chat_key = 'group' then 'group' else 'dm' end);
revoke all on public.chat_pins from anon;
grant select, insert, update, delete on public.chat_pins to authenticated;

-- Poll votes: one row per person per poll; options = indexes chosen
create table if not exists public.chat_poll_votes (
  scope text not null check (scope in ('dm', 'group')),
  message_id text not null,
  user_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  options smallint[] not null,
  created_at timestamptz not null default now(),
  primary key (scope, message_id, user_id)
);
alter table public.chat_poll_votes enable row level security;
drop policy if exists "poll votes: see" on public.chat_poll_votes;
drop policy if exists "poll votes: mine" on public.chat_poll_votes;
create policy "poll votes: see" on public.chat_poll_votes for select to authenticated
  using (public.chat_can_see(scope, message_id));
create policy "poll votes: mine" on public.chat_poll_votes for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.chat_can_see(scope, message_id));
revoke all on public.chat_poll_votes from anon;
grant select, insert, update, delete on public.chat_poll_votes to authenticated;
alter table public.chat_poll_votes replica identity full;

-- ── write rules ──────────────────────────────────────────────────────────
-- New message: server-owned fields start empty; media must be the sender's own
-- upload; blocked senders are refused; disappearing timer applied.
create or replace function public.chat_msg_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  author uuid;
  secs integer;
begin
  if tg_table_name = 'messages' then author := new.user_id; else author := new.sender_id; end if;
  new.media_gone_at := null;
  new.deleted_at := null;
  if new.media_path is not null then
    if me is not null and split_part(new.media_path, '/', 1) <> me::text then
      raise exception 'chat: media must be your own upload';
    end if;
    new.media_expires_at := now() + case when tg_table_name = 'messages' then interval '14 days' else interval '30 days' end;
  else
    new.media_expires_at := null;
  end if;
  if new.media_thumb is not null and length(new.media_thumb) > 6000 then new.media_thumb := null; end if;
  if new.poll is not null and (jsonb_typeof(new.poll -> 'options') <> 'array'
      or jsonb_array_length(new.poll -> 'options') not between 2 and 12) then
    raise exception 'chat: a poll needs 2 to 12 options';
  end if;
  if tg_table_name = 'private_messages' then
    new.delivered_at := null;
    new.media_received_at := null;
    if exists (select 1 from chat_blocks b where b.user_id = new.recipient_id and b.blocked_id = author) then
      raise exception 'chat: you can''t message this person';
    end if;
    select disappear_seconds into secs from chat_dm_settings where chat_key = chat_pair_key(author, new.recipient_id);
    new.expires_at := case when secs is null then null else now() + make_interval(secs => secs) end;
  end if;
  return new;
end $$;
drop trigger if exists chat_msg_before_insert on public.private_messages;
create trigger chat_msg_before_insert before insert on public.private_messages
  for each row execute function public.chat_msg_before_insert();
drop trigger if exists chat_msg_before_insert on public.messages;
create trigger chat_msg_before_insert before insert on public.messages
  for each row execute function public.chat_msg_before_insert();

-- Changes: runs after the older per-table triggers (names sort later).
--   recipient: may only set read / delivered / saved-on-phone
--   sender:    may edit the text, set a link preview, or delete for everyone
--   server (no auth.uid()): anything
create or replace function public.chat_msg_guard_update() returns trigger
language plpgsql set search_path = public as $$
declare
  me uuid := auth.uid();
  author uuid;
begin
  if me is null then return new; end if;
  if tg_table_name = 'messages' then author := old.user_id; else author := old.sender_id; end if;
  if me is distinct from author then
    if tg_table_name = 'messages' then
      -- an admin removing a Community message for everyone
      if new.deleted_at is not null and old.deleted_at is null and public.chat_is_admin() then
        old.deleted_at := now(); old.content := null; old.media_url := null; old.media_thumb := null;
        old.media_meta := null; old.link_preview := null; old.poll := null; old.mentions := null;
      end if;
      return old;
    end if;
    -- the recipient: take only the receipt fields from the change
    old.read_at := coalesce(old.read_at, new.read_at);
    old.delivered_at := coalesce(old.delivered_at, new.delivered_at, new.read_at);
    old.media_received_at := coalesce(old.media_received_at, new.media_received_at);
    return old;
  end if;
  -- the sender
  new.media_path := old.media_path;
  new.media_type := old.media_type;
  new.media_thumb := old.media_thumb;
  new.media_meta := old.media_meta;
  new.media_expires_at := old.media_expires_at;
  new.media_gone_at := old.media_gone_at;
  new.poll := old.poll;
  new.forwarded := old.forwarded;
  new.created_at := old.created_at;
  if tg_table_name = 'private_messages' then
    new.read_at := old.read_at;
    new.delivered_at := old.delivered_at;
    new.media_received_at := old.media_received_at;
    new.expires_at := old.expires_at;
  end if;
  if old.deleted_at is not null then return old; end if; -- deleted stays deleted
  if new.deleted_at is not null then
    new.deleted_at := now();
    new.content := null;
    new.media_url := null;
    new.media_thumb := null;
    new.media_meta := null;
    new.link_preview := null;
    new.poll := null;
    new.edited_at := old.edited_at;
    if tg_table_name = 'messages' then new.mentions := null; end if;
    -- media_path stays so the sweep can remove the file; nobody can open it (see chat_file_visible)
  end if;
  return new;
end $$;
drop trigger if exists chat_msg_guard_update on public.private_messages;
create trigger chat_msg_guard_update before update on public.private_messages
  for each row execute function public.chat_msg_guard_update();
drop trigger if exists chat_msg_guard_update on public.messages;
create trigger chat_msg_guard_update before update on public.messages
  for each row execute function public.chat_msg_guard_update();

-- Community: authors edit / delete their own messages (admins may delete any)
do $$
declare r record;
begin
  for r in select policyname from pg_policies where schemaname = 'public' and tablename = 'messages'
           and cmd in ('UPDATE') loop
    execute format('drop policy if exists %I on public.messages', r.policyname);
  end loop;
end $$;
alter table public.messages enable row level security;
create policy "community: authors change their own" on public.messages for update to authenticated
  using (user_id = auth.uid() or public.chat_is_admin()) with check (user_id = auth.uid() or public.chat_is_admin());
-- (existing select / insert / delete policies are left as they were)
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'messages' and cmd = 'SELECT') then
    execute 'create policy "community: everyone signed in reads" on public.messages for select to authenticated using (true)';
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'messages' and cmd = 'INSERT') then
    execute 'create policy "community: post as me" on public.messages for insert to authenticated with check (user_id = auth.uid())';
  end if;
end $$;
grant select, insert, update on public.messages to authenticated;

-- ── receipts ─────────────────────────────────────────────────────────────
-- The app calls this whenever it's open: everything waiting for me is delivered
create or replace function public.chat_mark_delivered() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if auth.uid() is null then return 0; end if;
  update private_messages set delivered_at = now()
   where recipient_id = auth.uid() and delivered_at is null;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.chat_mark_delivered() from public, anon;
grant execute on function public.chat_mark_delivered() to authenticated;

create or replace function public.chat_mark_read(p_other uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  update private_messages set read_at = now(), delivered_at = coalesce(delivered_at, now())
   where recipient_id = auth.uid() and sender_id = p_other and read_at is null;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.chat_mark_read(uuid) from public, anon;
grant execute on function public.chat_mark_read(uuid) to authenticated;

-- The recipient's phone saved the photo / file: the server copy can go
create or replace function public.chat_media_received(p_id text) returns boolean
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  update private_messages set media_received_at = now(), delivered_at = coalesce(delivered_at, now())
   where id::text = p_id and recipient_id = auth.uid() and media_path is not null and media_received_at is null;
  get diagnostics n = row_count;
  return n > 0;
end $$;
revoke all on function public.chat_media_received(text) from public, anon;
grant execute on function public.chat_media_received(text) to authenticated;

-- "last seen" for the header (from the app's 2-minute heartbeat)
create or replace function public.chat_last_seen(p_user uuid) returns timestamptz
language sql stable security definer set search_path = public as $$
  select case when auth.uid() is null then null
              when exists (select 1 from chat_blocks where user_id = p_user and blocked_id = auth.uid()) then null
              else (select last_seen_at from users where id = p_user) end
$$;
revoke all on function public.chat_last_seen(uuid) from public, anon;
grant execute on function public.chat_last_seen(uuid) to authenticated;

-- ── inbox (now with media kind, ticks and my chat settings) ──────────────
drop function if exists public.chat_inbox();
create function public.chat_inbox()
returns table (other_id uuid, other_name text, other_image text, last_content text, last_media text,
               last_at timestamptz, last_from_me boolean, unread integer,
               last_type text, last_deleted boolean, last_status text,
               muted_until timestamptz, archived boolean, pinned_at timestamptz)
language sql stable security definer set search_path = public as $$
  with mine as (
    select p.*, case when p.sender_id = auth.uid() then p.recipient_id else p.sender_id end as other
    from private_messages p
    where auth.uid() is not null and (p.sender_id = auth.uid() or p.recipient_id = auth.uid())
      and not exists (select 1 from chat_hidden h where h.user_id = auth.uid() and h.scope = 'dm' and h.message_id = p.id::text)
  ), last as (
    select distinct on (other) other, content, coalesce(media_url, media_path, case when media_thumb is not null then 'gone' end) as media,
           created_at, (sender_id = auth.uid()) as from_me,
           coalesce(media_type, case when poll is not null then 'poll' when media_url is not null then 'image' end) as mtype,
           deleted_at is not null as deleted,
           case when read_at is not null then 'read' when delivered_at is not null then 'delivered' else 'sent' end as status
    from mine where other is not null
    order by other, created_at desc
  ), unread as (
    select sender_id as other, count(*)::integer as n
    from private_messages
    where recipient_id = auth.uid() and read_at is null and deleted_at is null
    group by sender_id
  )
  select l.other, u.name, u.image, l.content, l.media, l.created_at, l.from_me, coalesce(un.n, 0),
         l.mtype, l.deleted, l.status, cp.muted_until, coalesce(cp.archived, false), cp.pinned_at
  from last l
  join users u on u.id = l.other
  left join unread un on un.other = l.other
  left join chat_prefs cp on cp.user_id = auth.uid() and cp.chat_key = chat_pair_key(auth.uid(), l.other)
  order by cp.pinned_at desc nulls last, l.created_at desc
  limit 300;
$$;
revoke all on function public.chat_inbox() from public, anon;
grant execute on function public.chat_inbox() to authenticated;

-- ── private file bucket ──────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-files', 'chat-files', false, 26214400, array[
  'image/jpeg', 'image/png', 'image/gif', 'image/webp',
  'video/mp4', 'video/quicktime', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/mpeg', 'audio/ogg', 'audio/webm',
  'application/pdf', 'application/zip', 'application/epub+zip', 'text/plain', 'application/octet-stream',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- who may open (sign a link to) a file
create or replace function public.chat_file_visible(p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (
    split_part(p_name, '/', 1) = auth.uid()::text
    or exists (select 1 from private_messages m
                where m.media_path = p_name and m.deleted_at is null and m.media_gone_at is null
                  and (m.sender_id = auth.uid() or m.recipient_id = auth.uid()))
    or exists (select 1 from messages m where m.media_path = p_name and m.deleted_at is null and m.media_gone_at is null))
$$;
revoke all on function public.chat_file_visible(text) from public, anon;
grant execute on function public.chat_file_visible(text) to authenticated;

drop policy if exists "chat files: upload own folder" on storage.objects;
drop policy if exists "chat files: open if in the chat" on storage.objects;
create policy "chat files: upload own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-files' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "chat files: open if in the chat" on storage.objects for select to authenticated
  using (bucket_id = 'chat-files' and public.chat_file_visible(name));

-- ── the sweep (push-events function, hourly) ─────────────────────────────
-- Files whose time is up: saved by the recipient, expired, deleted for
-- everyone, or orphaned (message gone / never sent).
create or replace function public.chat_media_due(p_limit integer default 500)
returns table (path text) language sql stable security definer set search_path = public, storage as $$
  (select media_path from private_messages
    where media_path is not null and media_gone_at is null
      and (media_received_at is not null or media_expires_at < now() or deleted_at is not null)
    limit p_limit)
  union
  (select media_path from messages
    where media_path is not null and media_gone_at is null
      and (media_expires_at < now() or deleted_at is not null)
    limit p_limit)
  union
  (select o.name from storage.objects o
    where o.bucket_id = 'chat-files' and o.created_at < now() - interval '6 hours'
      and not exists (select 1 from private_messages m where m.media_path = o.name and m.media_gone_at is null)
      and not exists (select 1 from messages m where m.media_path = o.name and m.media_gone_at is null)
    limit p_limit)
$$;
revoke all on function public.chat_media_due(integer) from public, anon, authenticated;

create or replace function public.chat_media_gone(p_paths text[]) returns integer
language plpgsql security definer set search_path = public as $$
declare a integer; b integer;
begin
  update private_messages set media_gone_at = now() where media_path = any(p_paths) and media_gone_at is null;
  get diagnostics a = row_count;
  update messages set media_gone_at = now() where media_path = any(p_paths) and media_gone_at is null;
  get diagnostics b = row_count;
  return a + b;
end $$;
revoke all on function public.chat_media_gone(text[]) from public, anon, authenticated;

-- Disappearing messages that have run out (their files go in the next sweep)
create or replace function public.chat_expire_messages() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  delete from private_messages where expires_at is not null and expires_at < now();
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.chat_expire_messages() from public, anon, authenticated;

commit;

-- ── live delivery for the new tables + schedules (separate: harmless if already set) ──
do $$
begin
  begin execute 'alter publication supabase_realtime add table public.chat_poll_votes'; exception when others then null; end;
  begin execute 'alter publication supabase_realtime add table public.chat_pins'; exception when others then null; end;
end $$;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    begin perform cron.unschedule('chat-media-sweep'); exception when others then null; end;
    begin perform cron.unschedule('chat-expire-messages'); exception when others then null; end;
    perform cron.schedule('chat-media-sweep', '17 * * * *', $job$
      select net.http_post(
        url := (select url from public.push_config where id = 1),
        body := jsonb_build_object('table', 'chat_media_sweep', 'op', 'CRON', 'record', '{}'::jsonb),
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', (select secret from public.push_config where id = 1)),
        timeout_milliseconds := 30000)
    $job$);
    perform cron.schedule('chat-expire-messages', '*/10 * * * *', $job$ select public.chat_expire_messages() $job$);
  else
    raise notice 'pg_cron is not enabled: turn it on (Database → Extensions) and re-run the bottom of this file';
  end if;
end $$;
