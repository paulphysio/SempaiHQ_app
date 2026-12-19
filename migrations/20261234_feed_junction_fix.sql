-- ════════════════════════════════════════════════════════════════════════
-- Fix for 20261233: feed_bookmarks and feed_post_views were keyed on
-- (user_id, post_id), which the API (PostgREST) reads as extra "posts ↔ users"
-- links. Then `author:users(...)` on a post became ambiguous and every
-- Crazy Corner query failed (PGRST201). Giving each table its own id, with
-- (user_id, post_id) kept unique, removes the ambiguity. No data changes.
-- ════════════════════════════════════════════════════════════════════════
begin;

alter table public.feed_bookmarks drop constraint if exists feed_bookmarks_pkey;
alter table public.feed_bookmarks add column if not exists id bigint generated always as identity;
alter table public.feed_bookmarks add primary key (id);
do $$ begin
  alter table public.feed_bookmarks add constraint feed_bookmarks_user_post_key unique (user_id, post_id);
exception when duplicate_object or duplicate_table then null; end $$;

alter table public.feed_post_views drop constraint if exists feed_post_views_pkey;
alter table public.feed_post_views add column if not exists id bigint generated always as identity;
alter table public.feed_post_views add primary key (id);
do $$ begin
  alter table public.feed_post_views add constraint feed_post_views_post_user_key unique (post_id, user_id);
exception when duplicate_object or duplicate_table then null; end $$;

commit;
notify pgrst, 'reload schema';
