-- ⚠️  DO NOT RUN until Claude confirms the app update is live everywhere. Running it early makes
-- ⚠️  every novel page blank (it happened on 2026-12-08). Undo: grant select on public.novels to anon, authenticated;
--
-- Lock novel chapter text: the public (anon) and signed-in users (authenticated) can no longer
-- read novels.chaptercontents directly. Readers get chapter text from the chapter-text server
-- function, which only returns chapters they may open; the server functions (service role) are
-- unaffected.
--
-- RUN THIS LAST, only after:
--   1. the chapter-text function is deployed and tested,
--   2. the app update (OTA) is out and the web app is rebuilt,
--   3. a few days have passed so most phones have picked up the update
--      (older app versions read the column directly and would show locked chapters as empty).
--
-- Postgres can't hide one column while the whole table is granted, so: take away table-wide
-- SELECT, then grant SELECT on every column except chaptercontents.
-- If a column is added to novels later, add it to this list too (or it won't be readable).

begin;

revoke select on public.novels from anon, authenticated;

grant select (
  id, title, image, summary, chaptertitles, user_id, advance_chapters, tags,
  viewers_count, is_visible, show_in_home, featured, status, spotlight_rank
) on public.novels to anon, authenticated;

commit;

-- Check (should list every column above for anon, and NOT chaptercontents):
-- select grantee, column_name from information_schema.column_privileges
--  where table_schema = 'public' and table_name = 'novels' and privilege_type = 'SELECT'
--    and grantee in ('anon', 'authenticated') order by grantee, column_name;

-- Undo (if something breaks):
-- grant select on public.novels to anon, authenticated;
