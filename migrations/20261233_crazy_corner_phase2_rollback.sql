-- Undo 20261233_crazy_corner_phase2.sql. Deletes bookmarks, pins, mutes,
-- views, quote links, edit history and reply threading (posts and replies
-- themselves stay).
begin;
drop trigger if exists push_event_ins on public.feed_shares;
alter table public.chat_reports drop constraint if exists chat_reports_scope_check;
delete from public.chat_reports where scope in ('post', 'reply');
alter table public.chat_reports add constraint chat_reports_scope_check check (scope in ('dm', 'group'));
drop trigger if exists feed_can_reply on public.feed_comments;
drop function if exists public.feed_can_reply();
drop table if exists public.feed_mutes;
drop table if exists public.feed_pins;
drop function if exists public.feed_saw_posts(uuid[]);
drop table if exists public.feed_post_views;

-- the count guard as it was before (20261202_crazy_corner.sql)
create or replace function public.feed_guard_counts() returns trigger
language plpgsql set search_path = public, extensions as $$
begin
  if pg_trigger_depth() > 1 then return new; end if;
  if tg_op = 'INSERT' then
    new.likes_count := 0;
    if tg_table_name = 'feed_posts' then new.comments_count := 0; new.shares_count := 0; end if;
  else
    new.likes_count := old.likes_count;
    if tg_table_name = 'feed_posts' then new.comments_count := old.comments_count; new.shares_count := old.shares_count; end if;
  end if;
  return new;
end $$;

alter table public.feed_posts drop constraint if exists feed_posts_reply_policy_check;
alter table public.feed_posts drop column if exists reply_policy;
alter table public.feed_posts drop column if exists edit_count;
alter table public.feed_posts drop column if exists edited_at;
alter table public.feed_posts drop column if exists views_count;

revoke select (created_at) on public.users from anon, authenticated;
drop table if exists public.feed_bookmarks;
drop trigger if exists feed_reply_same_post on public.feed_comments;
drop function if exists public.feed_reply_same_post();
alter table public.feed_posts drop constraint if exists feed_posts_quoted_post_id_fkey;
alter table public.feed_posts drop column if exists quoted_post_id;
alter table public.feed_comments drop constraint if exists feed_comments_parent_comment_id_fkey;
alter table public.feed_comments drop column if exists parent_comment_id;
commit;
