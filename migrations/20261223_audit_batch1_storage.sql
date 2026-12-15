-- ════════════════════════════════════════════════════════════════════════
-- Database audit, batch 1 (2026-12-16): file storage, exposed NFT keys, TRUNCATE.
--
-- 1. Storage. Before: two catch-all rules ("Allow all viewers", "Allow all uploads")
--    and open rules on covers / sempai / manga-pages / gifs / chat-media let anyone —
--    not even signed in — read paid manga pages and private chat files, and upload,
--    replace or delete any cover, profile picture or manga page.
--    Now:
--      · Viewing public images is unchanged: public buckets (covers, sempai, gifs,
--        chat-media, feed-images, bazaar-covers, kaito-adventure) serve their public
--        links without any rule.
--      · Private files (manga-images, manga-pages, chat-files, bazaar-books) only through
--        the app's server links (manga-chapter-pages, get-bazaar-book-url) or the
--        chat-files rule (people in that chat).
--      · Uploads: signed-in users only. Replace / delete: only files you uploaded
--        (or an admin). Your own files you can always read (needed for "upsert" uploads).
--      · Kept as they were: bazaar books/covers own-folder uploads, chat files rules,
--        chat media / feed images own-folder uploads, feed images delete own.
-- 2. nfts: holds 20 secret keys and no code uses it — no public access at all.
-- 3. TRUNCATE / TRIGGER / REFERENCES: the public never needs these. Removed from
--    anon + authenticated on every table, and for tables created later.
--
-- Undo: migrations/20261223_audit_batch1_storage_rollback.sql
-- ════════════════════════════════════════════════════════════════════════
begin;

-- ── 1. storage ────────────────────────────────────────────────────────────
drop policy if exists "Allow all uploads" on storage.objects;
drop policy if exists "Allow all viewers" on storage.objects;
drop policy if exists "Allow public read covers 1cmn924_0" on storage.objects;
drop policy if exists "Allow public read covers 1cmn924_1" on storage.objects;
drop policy if exists "Allow public read covers 1cmn924_2" on storage.objects;
drop policy if exists "Allow public read covers 1cmn924_3" on storage.objects;
drop policy if exists "Allow public read for chat-media" on storage.objects;
drop policy if exists "Allow public read for gifs 1w01b_0" on storage.objects;
drop policy if exists "Allow public uploads to chat-media" on storage.objects;
drop policy if exists "Allow public uploads to gifs 1w01b_0" on storage.objects;
drop policy if exists "Allow users 1mzco6j_0" on storage.objects;
drop policy if exists "Allow users 1mzco6j_1" on storage.objects;
drop policy if exists "Allow users 1mzco6j_2" on storage.objects;
drop policy if exists "Allow users 1mzco6j_3" on storage.objects;
drop policy if exists "Public read access for feed images" on storage.objects;
drop policy if exists "allow user edit profile 1k1pqal_0" on storage.objects;
drop policy if exists "allow user edit profile 1k1pqal_1" on storage.objects;
drop policy if exists "allow user edit profile 1k1pqal_2" on storage.objects;
drop policy if exists "allow user edit profile 1k1pqal_3" on storage.objects;
drop policy if exists "sempai: authenticated deletes" on storage.objects;
drop policy if exists "sempai: authenticated inserts" on storage.objects;
drop policy if exists "sempai: authenticated selects" on storage.objects;
drop policy if exists "sempai: authenticated updates" on storage.objects;

drop policy if exists "files: signed-in uploads" on storage.objects;
create policy "files: signed-in uploads" on storage.objects for insert to authenticated
  with check (bucket_id in ('covers', 'sempai', 'gifs', 'chat-media', 'manga-images', 'manga-pages'));

drop policy if exists "files: read my own" on storage.objects;
create policy "files: read my own" on storage.objects for select to authenticated
  using (owner_id = (select auth.uid())::text);

drop policy if exists "files: replace my own" on storage.objects;
create policy "files: replace my own" on storage.objects for update to authenticated
  using (owner_id = (select auth.uid())::text)
  with check (owner_id = (select auth.uid())::text);

drop policy if exists "files: delete my own" on storage.objects;
create policy "files: delete my own" on storage.objects for delete to authenticated
  using (owner_id = (select auth.uid())::text);

drop policy if exists "files: admins" on storage.objects;
create policy "files: admins" on storage.objects for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- ── 2. nfts (secret keys) ─────────────────────────────────────────────────
alter table public.nfts enable row level security;
revoke all on public.nfts from anon, authenticated;

-- ── 3. TRUNCATE / TRIGGER / REFERENCES ───────────────────────────────────
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke truncate, trigger, references on tables from anon, authenticated;

commit;
