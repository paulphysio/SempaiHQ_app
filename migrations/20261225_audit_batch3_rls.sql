-- ════════════════════════════════════════════════════════════════════════
-- Database audit, batch 3 (2026-12-16): row security on the 26 tables that had it off.
--
-- Before: anyone with the app's public key could read all of these tables (pending
-- withdrawals, referrals, points history, airdrops, reading reputation …). They could
-- not change them (no write permission), but reading was wide open.
--
-- Now every one has row security on. The server (edge functions, website API routes
-- with the server key, the SQL editor, security-definer functions) is unaffected.
-- Only what the app / website actually read stays readable, checked against the code:
--   · android_downloads  — everyone (the website's APK download page lists versions)
--   · pending_withdrawals — your own rows (Novels / Manga pages show your pending amount)
--   · user_activity       — your own rows (airdrop claim check)
--   · everything else     — no public reads. Nothing in the app or website reads them
--     directly, or they're empty / legacy (feed_likes, feed_post_views, reading_sessions,
--     comprehension_challenges, airdrop_transactions are only read by unused screens).
-- Reading a table with no matching rule returns no rows (not an error), so old app
-- copies don't crash.
-- Undo: migrations/20261225_audit_batch3_rls_rollback.sql
-- ════════════════════════════════════════════════════════════════════════
begin;

alter table public.airdrop_transactions      enable row level security;
alter table public.amethyst_inventory        enable row level security;
alter table public.android_downloads         enable row level security;
alter table public.banned_devices            enable row level security;
alter table public.benefactor_announcements  enable row level security;
alter table public.chapter_queue             enable row level security;
alter table public.comprehension_challenges  enable row level security;
alter table public.creator_schedule_tracking enable row level security;
alter table public.feed_likes                enable row level security;
alter table public.feed_post_views           enable row level security;
alter table public.kaito_leaderboard_rewards enable row level security;
alter table public.nfts                      enable row level security;
alter table public.pending_withdrawals       enable row level security;
alter table public.platform_settings         enable row level security;
alter table public.points_history            enable row level security;
alter table public.reading_reputation        enable row level security;
alter table public.reading_sessions          enable row level security;
alter table public.referrals                 enable row level security;
alter table public.reputation_stakes         enable row level security;
alter table public.rewards_log               enable row level security;
alter table public.slash_events              enable row level security;
alter table public.subscriptions             enable row level security;
alter table public.token_burns               enable row level security;
alter table public.user_activity             enable row level security;
alter table public.weekly_leaderboard        enable row level security;
alter table public.withdrawal_requests       enable row level security;

drop policy if exists "android_downloads: everyone reads" on public.android_downloads;
create policy "android_downloads: everyone reads" on public.android_downloads
  for select to anon, authenticated using (true);

drop policy if exists "pending_withdrawals: read my own" on public.pending_withdrawals;
create policy "pending_withdrawals: read my own" on public.pending_withdrawals
  for select to authenticated using (user_id in (select public.my_account_ids()));

drop policy if exists "user_activity: read my own" on public.user_activity;
create policy "user_activity: read my own" on public.user_activity
  for select to authenticated using (user_id in (select public.my_account_ids()));

commit;
