-- ════════════════════════════════════════════════════════════════════════
-- Database audit, batch 4 (2026-12-16): speed and clean-up. Nobody gains or loses access.
--
-- 1. 112 table rules re-ran auth.uid() / auth.jwt() / is_admin() once for EVERY row they
--    looked at. Wrapped in a sub-select, Postgres works them out once per query — same
--    result, much faster on big tables (notifications ~190k rows, money events, chat …).
-- 2. 54 foreign keys had no index (slow joins and slow deletes of a user / title).
-- 3. 7 duplicate indexes (same columns indexed twice) — one copy dropped; every write
--    to those tables does less work. users.wallet_address keeps the unique constraint the
--    two other tables' foreign keys point at.
-- 4. 46 functions had no fixed search path (Supabase warning: a caller could change
--    which tables they resolve to). Now pinned to public, extensions. call_edge_function
--    is left alone (it uses pg_net from another schema).
-- Not changed: "unused" indexes (the usage counters reset, so not proof), policies that
-- overlap (merging them risks changing who sees what), pg_net in public (moving it breaks it).
-- Undo: migrations/20261226_audit_batch4_speed_rollback.sql
-- ════════════════════════════════════════════════════════════════════════
begin;

-- 1. table rules
alter policy "manga_comments: remove own" on public."manga_comments" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "creator tips: insert own" on public."creator_tips" with check ((tipper_id = ( SELECT users.id
   FROM users
  WHERE (users.email = (( SELECT auth.jwt() AS jwt) ->> 'email'::text))
 LIMIT 1)));
alter policy "creator tips: read related" on public."creator_tips" using (((tipper_id = ( SELECT users.id
   FROM users
  WHERE (users.email = (( SELECT auth.jwt() AS jwt) ->> 'email'::text))
 LIMIT 1)) OR (creator_id = ( SELECT users.id
   FROM users
  WHERE (users.email = (( SELECT auth.jwt() AS jwt) ->> 'email'::text))
 LIMIT 1)) OR (( SELECT users."isSuperuser"
   FROM users
  WHERE (users.email = (( SELECT auth.jwt() AS jwt) ->> 'email'::text))
 LIMIT 1) = true)));
alter policy "bazaar refunds: admin read" on public."bazaar_refund_requests" using ((( SELECT users."isSuperuser"
   FROM users
  WHERE (users.email = (( SELECT auth.jwt() AS jwt) ->> 'email'::text))
 LIMIT 1) = true));
alter policy "bazaar purchases: admin read" on public."bazaar_purchases" using ((( SELECT users."isSuperuser"
   FROM users
  WHERE (users.email = (( SELECT auth.jwt() AS jwt) ->> 'email'::text))
 LIMIT 1) = true));
alter policy "novel_chapters: creator adds" on public."novel_chapters" with check ((owns_novel(novel_id) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "manga_detail_comments: add own" on public."manga_detail_comments" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "manga_detail_comments: edit own" on public."manga_detail_comments" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "manga_detail_comments: remove own" on public."manga_detail_comments" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "bazaar purchases: read own or own book sales" on public."bazaar_purchases" using (((buyer_id = ( SELECT users.id
   FROM users
  WHERE (users.email = (( SELECT auth.jwt() AS jwt) ->> 'email'::text))
 LIMIT 1)) OR (book_id IN ( SELECT bazaar_books.id
   FROM bazaar_books
  WHERE (bazaar_books.author_id = ( SELECT users.id
           FROM users
          WHERE (users.email = (( SELECT auth.jwt() AS jwt) ->> 'email'::text))
         LIMIT 1))))));
alter policy "bazaar refunds: read related" on public."bazaar_refund_requests" using (((requested_by = ( SELECT users.id
   FROM users
  WHERE (users.email = (( SELECT auth.jwt() AS jwt) ->> 'email'::text))
 LIMIT 1)) OR (purchase_id IN ( SELECT p.id
   FROM bazaar_purchases p
  WHERE ((p.buyer_id = ( SELECT users.id
           FROM users
          WHERE (users.email = (( SELECT auth.jwt() AS jwt) ->> 'email'::text))
         LIMIT 1)) OR (p.book_id IN ( SELECT bazaar_books.id
           FROM bazaar_books
          WHERE (bazaar_books.author_id = ( SELECT users.id
                   FROM users
                  WHERE (users.email = (( SELECT auth.jwt() AS jwt) ->> 'email'::text))
                 LIMIT 1)))))))));
alter policy "pioneer creators: read own" on public."pioneer_creators" using ((user_id = ( SELECT users.id
   FROM users
  WHERE (users.email = (( SELECT auth.jwt() AS jwt) ->> 'email'::text))
 LIMIT 1)));
alter policy "chapter_ratings: add own" on public."chapter_ratings" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "chapter_ratings: edit own" on public."chapter_ratings" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "Users can delete their own feed images" on storage."objects" using (((bucket_id = 'feed-images'::text) AND ((( SELECT auth.uid() AS uid))::text = (storage.foldername(name))[1])));
alter policy "comments: add own" on public."comments" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "comments: edit own" on public."comments" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "comments: remove own" on public."comments" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "manga_comments: add own" on public."manga_comments" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "manga_comments: edit own" on public."manga_comments" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "chapter_ratings: remove own" on public."chapter_ratings" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "feed_posts: add own" on public."feed_posts" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "feed_posts: edit own" on public."feed_posts" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "feed_posts: remove own" on public."feed_posts" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "feed_comments: add own" on public."feed_comments" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "feed_comments: edit own" on public."feed_comments" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "feed_comments: remove own" on public."feed_comments" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "feed_post_likes: add own" on public."feed_post_likes" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "polls: add own" on public."polls" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "feed_post_likes: edit own" on public."feed_post_likes" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "feed_post_likes: remove own" on public."feed_post_likes" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "feed_comment_likes: add own" on public."feed_comment_likes" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "feed_comment_likes: edit own" on public."feed_comment_likes" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "feed_comment_likes: remove own" on public."feed_comment_likes" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "feed_shares: add own" on public."feed_shares" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "feed_shares: edit own" on public."feed_shares" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "feed_shares: remove own" on public."feed_shares" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "polls: edit own" on public."polls" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "polls: remove own" on public."polls" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "votes: add own" on public."votes" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "votes: edit own" on public."votes" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "votes: remove own" on public."votes" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "hoard_items: add own" on public."hoard_items" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "hoard_items: edit own" on public."hoard_items" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "hoard_items: remove own" on public."hoard_items" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "writer_profiles: add own" on public."writer_profiles" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "writer_profiles: edit own" on public."writer_profiles" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "writer_profiles: remove own" on public."writer_profiles" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "messages: add own" on public."messages" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "messages: remove own" on public."messages" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "feed_follows: follow" on public."feed_follows" with check ((follower_id = ( SELECT auth.uid() AS uid)));
alter policy "feed_follows: unfollow" on public."feed_follows" using ((follower_id = ( SELECT auth.uid() AS uid)));
alter policy "reading_progress: own rows" on public."reading_progress" using ((user_id = ( SELECT auth.uid() AS uid))) with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "reading_time_sessions: own rows" on public."reading_time_sessions" using ((user_id = ( SELECT auth.uid() AS uid))) with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "manga_interactions: own rows" on public."manga_interactions" using ((user_id = ( SELECT auth.uid() AS uid))) with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "feed_user_engagement: own rows" on public."feed_user_engagement" using ((user_id = ( SELECT auth.uid() AS uid))) with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "notifications: mine" on public."notifications" using (((user_id = ( SELECT auth.uid() AS uid)) OR (recipient_wallet_address IN ( SELECT my_wallets() AS my_wallets))));
alter policy "notifications: mark read" on public."notifications" using (((user_id = ( SELECT auth.uid() AS uid)) OR (recipient_wallet_address IN ( SELECT my_wallets() AS my_wallets)))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR (recipient_wallet_address IN ( SELECT my_wallets() AS my_wallets))));
alter policy "notifications: clear mine" on public."notifications" using (((user_id = ( SELECT auth.uid() AS uid)) OR (recipient_wallet_address IN ( SELECT my_wallets() AS my_wallets))));
alter policy "users: create my row" on public."users" with check ((id = ( SELECT auth.uid() AS uid)));
alter policy "novels: writers add" on public."novels" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "novels: writer edits" on public."novels" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "novels: writer deletes" on public."novels" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "manga: artists add" on public."manga" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "manga: artist edits" on public."manga" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "manga: artist deletes" on public."manga" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "manga_chapters: artist writes" on public."manga_chapters" using ((owns_manga(manga_id) OR ( SELECT public.is_admin() AS is_admin))) with check ((owns_manga(manga_id) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "manga_pages: artist manages" on public."manga_pages" using ((owns_manga_chapter(chapter_id) OR ( SELECT public.is_admin() AS is_admin))) with check ((owns_manga_chapter(chapter_id) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "writer_announcements: writer posts" on public."writer_announcements" using (((writer_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((writer_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "announcements: owner or admin" on public."announcements" using ((((user_id = ( SELECT auth.uid() AS uid)) AND (NOT COALESCE(is_superuser_announcement, false))) OR ( SELECT public.is_admin() AS is_admin))) with check ((((user_id = ( SELECT auth.uid() AS uid)) AND (NOT COALESCE(is_superuser_announcement, false))) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "creator_applications: mine or admin" on public."creator_applications" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "creator_applications: apply" on public."creator_applications" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "creator_applications: admin reviews" on public."creator_applications" using (( SELECT public.is_admin() AS is_admin)) with check (( SELECT public.is_admin() AS is_admin));
alter policy "support_requests: admins read" on public."support_requests" using (( SELECT public.is_admin() AS is_admin));
alter policy "users: edit my row" on public."users" using (((id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "gifs: admins manage" on public."gifs" using (( SELECT public.is_admin() AS is_admin)) with check (( SELECT public.is_admin() AS is_admin));
alter policy "bazaar_books: admins edit" on public."bazaar_books" using (( SELECT public.is_admin() AS is_admin)) with check (( SELECT public.is_admin() AS is_admin));
alter policy "bazaar_read_sessions: own" on public."bazaar_read_sessions" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "challenge_attempts: own session" on public."challenge_attempts" using ((EXISTS ( SELECT 1
   FROM reading_sessions s
  WHERE ((s.id = challenge_attempts.session_id) AND (s.user_id = ( SELECT auth.uid() AS uid)))))) with check ((EXISTS ( SELECT 1
   FROM reading_sessions s
  WHERE ((s.id = challenge_attempts.session_id) AND (s.user_id = ( SELECT auth.uid() AS uid))))));
alter policy "manga_subscriptions: mine" on public."manga_subscriptions" using ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "user_wallets: save mine" on public."user_wallets" with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "user_wallets: replace mine" on public."user_wallets" using ((user_id = ( SELECT auth.uid() AS uid))) with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "novel_chapters: creator edits" on public."novel_chapters" using ((owns_novel(novel_id) OR ( SELECT public.is_admin() AS is_admin))) with check ((owns_novel(novel_id) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "novel_chapters: creator removes" on public."novel_chapters" using ((owns_novel(novel_id) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "marketplace_listings: seller edits" on public."marketplace_listings" using (((seller_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin))) with check (((seller_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "marketplace_listings: seller removes" on public."marketplace_listings" using (((seller_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "writer_applications: own" on public."writer_applications" using (((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "points_ledger: own" on public."points_ledger" using ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "chapter_reads: own" on public."chapter_reads" using ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "reactions: remove my own" on public."chat_reactions" using ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "bazaar_books: read" on public."bazaar_books" using ((((status)::text = 'active'::text) OR (author_id IN ( SELECT my_account_ids() AS my_account_ids)) OR ( SELECT public.is_admin() AS is_admin)));
alter policy "feed images: upload own folder" on storage."objects" with check (((bucket_id = 'feed-images'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text)));
alter policy "dm: my conversations" on public."private_messages" using (((sender_id = ( SELECT auth.uid() AS uid)) OR (recipient_id = ( SELECT auth.uid() AS uid)) OR (sender_wallet IN ( SELECT my_wallets() AS my_wallets)) OR (recipient_wallet IN ( SELECT my_wallets() AS my_wallets))));
alter policy "hq pass: see my own" on public."hq_passes" using ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "dm: send as me" on public."private_messages" with check (((sender_id = ( SELECT auth.uid() AS uid)) AND (recipient_id IS NOT NULL) AND (recipient_id <> ( SELECT auth.uid() AS uid))));
alter policy "dm: sender edits, recipient marks read" on public."private_messages" using (((sender_id = ( SELECT auth.uid() AS uid)) OR (recipient_id = ( SELECT auth.uid() AS uid)))) with check (((sender_id = ( SELECT auth.uid() AS uid)) OR (recipient_id = ( SELECT auth.uid() AS uid))));
alter policy "dm: sender deletes" on public."private_messages" using ((sender_id = ( SELECT auth.uid() AS uid)));
alter policy "chat media: upload own folder" on storage."objects" with check (((bucket_id = 'chat-media'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text)));
alter policy "reactions: add my own" on public."chat_reactions" with check (((user_id = ( SELECT auth.uid() AS uid)) AND chat_can_see(scope, message_id)));
alter policy "reactions: change my own" on public."chat_reactions" using ((user_id = ( SELECT auth.uid() AS uid))) with check (((user_id = ( SELECT auth.uid() AS uid)) AND chat_can_see(scope, message_id)));
alter policy "reward payouts: own" on public."reward_payouts" using ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "writer_held_earnings_own_read" on public."writer_held_earnings" using ((author_id = ( SELECT auth.uid() AS uid)));
alter policy "dm settings: members" on public."chat_dm_settings" using ((chat_in(chat_key) AND (chat_key <> 'group'::text))) with check ((chat_in(chat_key) AND (chat_key <> 'group'::text) AND (set_by = ( SELECT auth.uid() AS uid))));
alter policy "chat prefs: mine" on public."chat_prefs" using ((user_id = ( SELECT auth.uid() AS uid))) with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "chat blocks: mine" on public."chat_blocks" using ((user_id = ( SELECT auth.uid() AS uid))) with check ((user_id = ( SELECT auth.uid() AS uid)));
alter policy "chat reports: file my own" on public."chat_reports" with check ((reporter_id = ( SELECT auth.uid() AS uid)));
alter policy "chat stars: mine" on public."chat_stars" using ((user_id = ( SELECT auth.uid() AS uid))) with check (((user_id = ( SELECT auth.uid() AS uid)) AND chat_in(chat_key)));
alter policy "chat hidden: mine" on public."chat_hidden" using ((user_id = ( SELECT auth.uid() AS uid))) with check (((user_id = ( SELECT auth.uid() AS uid)) AND chat_in(chat_key)));
alter policy "chat pins: set" on public."chat_pins" using ((chat_in(chat_key) AND ((chat_key <> 'group'::text) OR chat_is_admin()))) with check ((chat_in(chat_key) AND ((chat_key <> 'group'::text) OR chat_is_admin()) AND (pinned_by = ( SELECT auth.uid() AS uid)) AND (scope =
CASE
    WHEN (chat_key = 'group'::text) THEN 'group'::text
    ELSE 'dm'::text
END)));
alter policy "poll votes: mine" on public."chat_poll_votes" using ((user_id = ( SELECT auth.uid() AS uid))) with check (((user_id = ( SELECT auth.uid() AS uid)) AND chat_can_see(scope, message_id)));
alter policy "community: authors change their own" on public."messages" using (((user_id = ( SELECT auth.uid() AS uid)) OR chat_is_admin())) with check (((user_id = ( SELECT auth.uid() AS uid)) OR chat_is_admin()));
alter policy "chat files: upload own folder" on storage."objects" with check (((bucket_id = 'chat-files'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text)));

-- 2. foreign-key indexes
create index if not exists idx_airdrop_transactions_user_id on public.airdrop_transactions (user_id);
create index if not exists idx_announcements_user_id on public.announcements (user_id);
create index if not exists idx_bazaar_refund_requests_requested_by on public.bazaar_refund_requests (requested_by);
create index if not exists idx_bazaar_refund_requests_resolved_by on public.bazaar_refund_requests (resolved_by);
create index if not exists idx_benefactor_announcements_creator_id on public.benefactor_announcements (creator_id);
create index if not exists idx_chat_blocks_blocked_id on public.chat_blocks (blocked_id);
create index if not exists idx_chat_pins_pinned_by on public.chat_pins (pinned_by);
create index if not exists idx_chat_poll_votes_user_id on public.chat_poll_votes (user_id);
create index if not exists idx_chat_reactions_user_id on public.chat_reactions (user_id);
create index if not exists idx_chat_reports_reported_user on public.chat_reports (reported_user);
create index if not exists idx_chat_reports_reporter_id on public.chat_reports (reporter_id);
create index if not exists idx_comments_user_id on public.comments (user_id);
create index if not exists idx_comments_novel_id on public.comments (novel_id);
create index if not exists idx_comments_parent_id on public.comments (parent_id);
create index if not exists idx_creator_applications_user_id on public.creator_applications (user_id);
create index if not exists idx_creator_schedule_tracking_creator_id on public.creator_schedule_tracking (creator_id);
create index if not exists idx_lending_rewards_book_id on public.lending_rewards (book_id);
create index if not exists idx_lending_rewards_recipient_id on public.lending_rewards (recipient_id);
create index if not exists idx_manga_user_id on public.manga (user_id);
create index if not exists idx_manga_comments_parent_id on public.manga_comments (parent_id);
create index if not exists idx_manga_comments_user_id on public.manga_comments (user_id);
create index if not exists idx_manga_comments_manga_id on public.manga_comments (manga_id);
create index if not exists idx_manga_comments_chapter_id on public.manga_comments (chapter_id);
create index if not exists idx_manga_detail_comments_manga_id on public.manga_detail_comments (manga_id);
create index if not exists idx_manga_detail_comments_user_id on public.manga_detail_comments (user_id);
create index if not exists idx_manga_detail_comments_parent_id on public.manga_detail_comments (parent_id);
create index if not exists idx_manga_interactions_manga_id on public.manga_interactions (manga_id);
create index if not exists idx_manga_interactions_user_id on public.manga_interactions (user_id);
create index if not exists idx_manga_subscriptions_manga_id on public.manga_subscriptions (manga_id);
create index if not exists idx_messages_user_id on public.messages (user_id);
create index if not exists idx_notifications_novel_id on public.notifications (novel_id);
create index if not exists idx_notifications_user_id on public.notifications (user_id);
create index if not exists idx_notifications_manga_id on public.notifications (manga_id);
create index if not exists idx_novel_interactions_novel_id on public.novel_interactions (novel_id);
create index if not exists idx_novels_user_id on public.novels (user_id);
create index if not exists idx_pending_withdrawals_user_id on public.pending_withdrawals (user_id);
create index if not exists idx_pioneer_creators_creator_id on public.pioneer_creators (creator_id);
create index if not exists idx_private_messages_recipient_wallet on public.private_messages (recipient_wallet);
create index if not exists idx_private_messages_sender_wallet on public.private_messages (sender_wallet);
create index if not exists idx_private_messages_parent_id on public.private_messages (parent_id);
create index if not exists idx_reading_time_sessions_novel_id on public.reading_time_sessions (novel_id);
create index if not exists idx_reading_time_sessions_user_id on public.reading_time_sessions (user_id);
create index if not exists idx_referrals_inviter_id on public.referrals (inviter_id);
create index if not exists idx_referrals_invitee_id on public.referrals (invitee_id);
create index if not exists idx_subscriptions_user_id on public.subscriptions (user_id);
create index if not exists idx_unlocked_manga_chapters_chapter_id on public.unlocked_manga_chapters (chapter_id);
create index if not exists idx_unlocked_manga_chapters_manga_id on public.unlocked_manga_chapters (manga_id);
create index if not exists idx_unlocked_story_chapters_story_id on public.unlocked_story_chapters (story_id);
create index if not exists idx_unlocked_story_chapters_user_id on public.unlocked_story_chapters (user_id);
create index if not exists idx_wallet_events_source_user_id on public.wallet_events (source_user_id);
create index if not exists idx_wallet_events_destination_user_id on public.wallet_events (destination_user_id);
create index if not exists idx_writer_announcements_novel_id on public.writer_announcements (novel_id);
create index if not exists idx_writer_announcements_writer_id on public.writer_announcements (writer_id);
create index if not exists idx_writer_applications_user_id on public.writer_applications (user_id);

-- 3. duplicate indexes
drop index if exists public.idx_amethyst_balances_wallet_address;
drop index if exists public.idx_challenge_attempts_challenge_id;
drop index if exists public.idx_challenge_attempts_session_id;
drop index if exists public.idx_reading_reputation_user_id;
alter table public.chapter_queue drop constraint if exists unique_novel_chapter;
alter table public.pending_withdrawals drop constraint if exists pending_withdrawals_id_key;
alter table public.users drop constraint if exists users_wallet_address_key;

-- 4. function search paths
alter function expire_writer_subscription() set search_path = public, extensions;
alter function money_event_category(text) set search_path = public, extensions;
alter function money_events_set_category() set search_path = public, extensions;
alter function increment_viewers_count(uuid,uuid) set search_path = public, extensions;
alter function handle_updated_at() set search_path = public, extensions;
alter function set_ad_watched_date() set search_path = public, extensions;
alter function determine_winner() set search_path = public, extensions;
alter function update_game_choice(uuid,text,text) set search_path = public, extensions;
alter function get_trending_polls() set search_path = public, extensions;
alter function chat_pair_key(uuid,uuid) set search_path = public, extensions;
alter function chat_in(text) set search_path = public, extensions;
alter function get_benefactor_leaderboard(integer) set search_path = public, extensions;
alter function update_benefactor_level() set search_path = public, extensions;
alter function expire_benefactor_access() set search_path = public, extensions;
alter function update_schedule_tracking() set search_path = public, extensions;
alter function calculate_effective_points(bigint,bigint) set search_path = public, extensions;
alter function update_amethyst_balance(uuid,text) set search_path = public, extensions;
alter function get_amethyst_balance(uuid) set search_path = public, extensions;
alter function increment_amethyst_balance(uuid,bigint) set search_path = public, extensions;
alter function calculate_reading_reputation_score(uuid) set search_path = public, extensions;
alter function get_user_tier(integer) set search_path = public, extensions;
alter function update_user_reputation(uuid,integer,integer,boolean) set search_path = public, extensions;
alter function update_reputation_on_session_complete() set search_path = public, extensions;
alter function update_reputation_score() set search_path = public, extensions;
alter function update_updated_at_column() set search_path = public, extensions;
alter function increment_post_likes(uuid) set search_path = public, extensions;
alter function decrement_post_likes(uuid) set search_path = public, extensions;
alter function increment_comment_likes(uuid) set search_path = public, extensions;
alter function decrement_comment_likes(uuid) set search_path = public, extensions;
alter function increment_post_comments(uuid) set search_path = public, extensions;
alter function decrement_post_comments(uuid) set search_path = public, extensions;
alter function calculate_post_score(uuid,uuid,timestamp with time zone) set search_path = public, extensions;
alter function get_personalized_feed(uuid,integer,integer) set search_path = public, extensions;
alter function get_novel_with_views(uuid) set search_path = public, extensions;
alter function debit_smp(uuid,numeric) set search_path = public, extensions;
alter function credit_smp(uuid,numeric) set search_path = public, extensions;
alter function check_daily_withdrawal_limit(uuid,numeric) set search_path = public, extensions;
alter function update_withdrawal_status(uuid,text,text,text) set search_path = public, extensions;
alter function update_feed_posts_updated_at() set search_path = public, extensions;
alter function award_amethyst(uuid,bigint,character varying,character varying,jsonb) set search_path = public, extensions;
alter function award_points(uuid,bigint,character varying,character varying,jsonb) set search_path = public, extensions;
alter function points_period_start(text) set search_path = public, extensions;
alter function feed_guard_counts() set search_path = public, extensions;
alter function chat_dm_before_update() set search_path = public, extensions;
alter function reward_cycle_epoch() set search_path = public, extensions;
alter function reward_cycle_at(timestamp with time zone) set search_path = public, extensions;

commit;
