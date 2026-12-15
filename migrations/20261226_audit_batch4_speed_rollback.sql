-- Undo for 20261226_audit_batch4_speed.sql (restores the rules, indexes and settings exactly as they were on 2026-12-16).
begin;
-- 1
alter policy "manga_comments: remove own" on public."manga_comments" using (((user_id = auth.uid()) OR is_admin()));
alter policy "creator tips: insert own" on public."creator_tips" with check ((tipper_id = ( SELECT users.id
   FROM users
  WHERE (users.email = (auth.jwt() ->> 'email'::text))
 LIMIT 1)));
alter policy "creator tips: read related" on public."creator_tips" using (((tipper_id = ( SELECT users.id
   FROM users
  WHERE (users.email = (auth.jwt() ->> 'email'::text))
 LIMIT 1)) OR (creator_id = ( SELECT users.id
   FROM users
  WHERE (users.email = (auth.jwt() ->> 'email'::text))
 LIMIT 1)) OR (( SELECT users."isSuperuser"
   FROM users
  WHERE (users.email = (auth.jwt() ->> 'email'::text))
 LIMIT 1) = true)));
alter policy "bazaar refunds: admin read" on public."bazaar_refund_requests" using ((( SELECT users."isSuperuser"
   FROM users
  WHERE (users.email = (auth.jwt() ->> 'email'::text))
 LIMIT 1) = true));
alter policy "bazaar purchases: admin read" on public."bazaar_purchases" using ((( SELECT users."isSuperuser"
   FROM users
  WHERE (users.email = (auth.jwt() ->> 'email'::text))
 LIMIT 1) = true));
alter policy "novel_chapters: creator adds" on public."novel_chapters" with check ((owns_novel(novel_id) OR is_admin()));
alter policy "manga_detail_comments: add own" on public."manga_detail_comments" with check ((user_id = auth.uid()));
alter policy "manga_detail_comments: edit own" on public."manga_detail_comments" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "manga_detail_comments: remove own" on public."manga_detail_comments" using (((user_id = auth.uid()) OR is_admin()));
alter policy "bazaar purchases: read own or own book sales" on public."bazaar_purchases" using (((buyer_id = ( SELECT users.id
   FROM users
  WHERE (users.email = (auth.jwt() ->> 'email'::text))
 LIMIT 1)) OR (book_id IN ( SELECT bazaar_books.id
   FROM bazaar_books
  WHERE (bazaar_books.author_id = ( SELECT users.id
           FROM users
          WHERE (users.email = (auth.jwt() ->> 'email'::text))
         LIMIT 1))))));
alter policy "bazaar refunds: read related" on public."bazaar_refund_requests" using (((requested_by = ( SELECT users.id
   FROM users
  WHERE (users.email = (auth.jwt() ->> 'email'::text))
 LIMIT 1)) OR (purchase_id IN ( SELECT p.id
   FROM bazaar_purchases p
  WHERE ((p.buyer_id = ( SELECT users.id
           FROM users
          WHERE (users.email = (auth.jwt() ->> 'email'::text))
         LIMIT 1)) OR (p.book_id IN ( SELECT bazaar_books.id
           FROM bazaar_books
          WHERE (bazaar_books.author_id = ( SELECT users.id
                   FROM users
                  WHERE (users.email = (auth.jwt() ->> 'email'::text))
                 LIMIT 1)))))))));
alter policy "pioneer creators: read own" on public."pioneer_creators" using ((user_id = ( SELECT users.id
   FROM users
  WHERE (users.email = (auth.jwt() ->> 'email'::text))
 LIMIT 1)));
alter policy "chapter_ratings: add own" on public."chapter_ratings" with check ((user_id = auth.uid()));
alter policy "chapter_ratings: edit own" on public."chapter_ratings" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "Users can delete their own feed images" on storage."objects" using (((bucket_id = 'feed-images'::text) AND ((auth.uid())::text = (storage.foldername(name))[1])));
alter policy "comments: add own" on public."comments" with check ((user_id = auth.uid()));
alter policy "comments: edit own" on public."comments" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "comments: remove own" on public."comments" using (((user_id = auth.uid()) OR is_admin()));
alter policy "manga_comments: add own" on public."manga_comments" with check ((user_id = auth.uid()));
alter policy "manga_comments: edit own" on public."manga_comments" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "chapter_ratings: remove own" on public."chapter_ratings" using (((user_id = auth.uid()) OR is_admin()));
alter policy "feed_posts: add own" on public."feed_posts" with check ((user_id = auth.uid()));
alter policy "feed_posts: edit own" on public."feed_posts" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "feed_posts: remove own" on public."feed_posts" using (((user_id = auth.uid()) OR is_admin()));
alter policy "feed_comments: add own" on public."feed_comments" with check ((user_id = auth.uid()));
alter policy "feed_comments: edit own" on public."feed_comments" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "feed_comments: remove own" on public."feed_comments" using (((user_id = auth.uid()) OR is_admin()));
alter policy "feed_post_likes: add own" on public."feed_post_likes" with check ((user_id = auth.uid()));
alter policy "polls: add own" on public."polls" with check ((user_id = auth.uid()));
alter policy "feed_post_likes: edit own" on public."feed_post_likes" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "feed_post_likes: remove own" on public."feed_post_likes" using (((user_id = auth.uid()) OR is_admin()));
alter policy "feed_comment_likes: add own" on public."feed_comment_likes" with check ((user_id = auth.uid()));
alter policy "feed_comment_likes: edit own" on public."feed_comment_likes" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "feed_comment_likes: remove own" on public."feed_comment_likes" using (((user_id = auth.uid()) OR is_admin()));
alter policy "feed_shares: add own" on public."feed_shares" with check ((user_id = auth.uid()));
alter policy "feed_shares: edit own" on public."feed_shares" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "feed_shares: remove own" on public."feed_shares" using (((user_id = auth.uid()) OR is_admin()));
alter policy "polls: edit own" on public."polls" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "polls: remove own" on public."polls" using (((user_id = auth.uid()) OR is_admin()));
alter policy "votes: add own" on public."votes" with check ((user_id = auth.uid()));
alter policy "votes: edit own" on public."votes" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "votes: remove own" on public."votes" using (((user_id = auth.uid()) OR is_admin()));
alter policy "hoard_items: add own" on public."hoard_items" with check ((user_id = auth.uid()));
alter policy "hoard_items: edit own" on public."hoard_items" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "hoard_items: remove own" on public."hoard_items" using (((user_id = auth.uid()) OR is_admin()));
alter policy "writer_profiles: add own" on public."writer_profiles" with check ((user_id = auth.uid()));
alter policy "writer_profiles: edit own" on public."writer_profiles" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "writer_profiles: remove own" on public."writer_profiles" using (((user_id = auth.uid()) OR is_admin()));
alter policy "messages: add own" on public."messages" with check ((user_id = auth.uid()));
alter policy "messages: remove own" on public."messages" using (((user_id = auth.uid()) OR is_admin()));
alter policy "feed_follows: follow" on public."feed_follows" with check ((follower_id = auth.uid()));
alter policy "feed_follows: unfollow" on public."feed_follows" using ((follower_id = auth.uid()));
alter policy "reading_progress: own rows" on public."reading_progress" using ((user_id = auth.uid())) with check ((user_id = auth.uid()));
alter policy "reading_time_sessions: own rows" on public."reading_time_sessions" using ((user_id = auth.uid())) with check ((user_id = auth.uid()));
alter policy "manga_interactions: own rows" on public."manga_interactions" using ((user_id = auth.uid())) with check ((user_id = auth.uid()));
alter policy "feed_user_engagement: own rows" on public."feed_user_engagement" using ((user_id = auth.uid())) with check ((user_id = auth.uid()));
alter policy "notifications: mine" on public."notifications" using (((user_id = auth.uid()) OR (recipient_wallet_address IN ( SELECT my_wallets() AS my_wallets))));
alter policy "notifications: mark read" on public."notifications" using (((user_id = auth.uid()) OR (recipient_wallet_address IN ( SELECT my_wallets() AS my_wallets)))) with check (((user_id = auth.uid()) OR (recipient_wallet_address IN ( SELECT my_wallets() AS my_wallets))));
alter policy "notifications: clear mine" on public."notifications" using (((user_id = auth.uid()) OR (recipient_wallet_address IN ( SELECT my_wallets() AS my_wallets))));
alter policy "users: create my row" on public."users" with check ((id = auth.uid()));
alter policy "novels: writers add" on public."novels" with check ((user_id = auth.uid()));
alter policy "novels: writer edits" on public."novels" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "novels: writer deletes" on public."novels" using (((user_id = auth.uid()) OR is_admin()));
alter policy "manga: artists add" on public."manga" with check ((user_id = auth.uid()));
alter policy "manga: artist edits" on public."manga" using (((user_id = auth.uid()) OR is_admin())) with check (((user_id = auth.uid()) OR is_admin()));
alter policy "manga: artist deletes" on public."manga" using (((user_id = auth.uid()) OR is_admin()));
alter policy "manga_chapters: artist writes" on public."manga_chapters" using ((owns_manga(manga_id) OR is_admin())) with check ((owns_manga(manga_id) OR is_admin()));
alter policy "manga_pages: artist manages" on public."manga_pages" using ((owns_manga_chapter(chapter_id) OR is_admin())) with check ((owns_manga_chapter(chapter_id) OR is_admin()));
alter policy "writer_announcements: writer posts" on public."writer_announcements" using (((writer_id = auth.uid()) OR is_admin())) with check (((writer_id = auth.uid()) OR is_admin()));
alter policy "announcements: owner or admin" on public."announcements" using ((((user_id = auth.uid()) AND (NOT COALESCE(is_superuser_announcement, false))) OR is_admin())) with check ((((user_id = auth.uid()) AND (NOT COALESCE(is_superuser_announcement, false))) OR is_admin()));
alter policy "creator_applications: mine or admin" on public."creator_applications" using (((user_id = auth.uid()) OR is_admin()));
alter policy "creator_applications: apply" on public."creator_applications" with check ((user_id = auth.uid()));
alter policy "creator_applications: admin reviews" on public."creator_applications" using (is_admin()) with check (is_admin());
alter policy "support_requests: admins read" on public."support_requests" using (is_admin());
alter policy "users: edit my row" on public."users" using (((id = auth.uid()) OR is_admin())) with check (((id = auth.uid()) OR is_admin()));
alter policy "gifs: admins manage" on public."gifs" using (is_admin()) with check (is_admin());
alter policy "bazaar_books: admins edit" on public."bazaar_books" using (is_admin()) with check (is_admin());
alter policy "bazaar_read_sessions: own" on public."bazaar_read_sessions" using (((user_id = auth.uid()) OR is_admin())) with check ((user_id = auth.uid()));
alter policy "challenge_attempts: own session" on public."challenge_attempts" using ((EXISTS ( SELECT 1
   FROM reading_sessions s
  WHERE ((s.id = challenge_attempts.session_id) AND (s.user_id = auth.uid()))))) with check ((EXISTS ( SELECT 1
   FROM reading_sessions s
  WHERE ((s.id = challenge_attempts.session_id) AND (s.user_id = auth.uid())))));
alter policy "manga_subscriptions: mine" on public."manga_subscriptions" using ((user_id = auth.uid()));
alter policy "user_wallets: save mine" on public."user_wallets" with check ((user_id = auth.uid()));
alter policy "user_wallets: replace mine" on public."user_wallets" using ((user_id = auth.uid())) with check ((user_id = auth.uid()));
alter policy "novel_chapters: creator edits" on public."novel_chapters" using ((owns_novel(novel_id) OR is_admin())) with check ((owns_novel(novel_id) OR is_admin()));
alter policy "novel_chapters: creator removes" on public."novel_chapters" using ((owns_novel(novel_id) OR is_admin()));
alter policy "marketplace_listings: seller edits" on public."marketplace_listings" using (((seller_id = auth.uid()) OR is_admin())) with check (((seller_id = auth.uid()) OR is_admin()));
alter policy "marketplace_listings: seller removes" on public."marketplace_listings" using (((seller_id = auth.uid()) OR is_admin()));
alter policy "writer_applications: own" on public."writer_applications" using (((user_id = auth.uid()) OR is_admin()));
alter policy "points_ledger: own" on public."points_ledger" using ((user_id = auth.uid()));
alter policy "chapter_reads: own" on public."chapter_reads" using ((user_id = auth.uid()));
alter policy "reactions: remove my own" on public."chat_reactions" using ((user_id = auth.uid()));
alter policy "bazaar_books: read" on public."bazaar_books" using ((((status)::text = 'active'::text) OR (author_id IN ( SELECT my_account_ids() AS my_account_ids)) OR is_admin()));
alter policy "feed images: upload own folder" on storage."objects" with check (((bucket_id = 'feed-images'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
alter policy "dm: my conversations" on public."private_messages" using (((sender_id = auth.uid()) OR (recipient_id = auth.uid()) OR (sender_wallet IN ( SELECT my_wallets() AS my_wallets)) OR (recipient_wallet IN ( SELECT my_wallets() AS my_wallets))));
alter policy "hq pass: see my own" on public."hq_passes" using ((user_id = auth.uid()));
alter policy "dm: send as me" on public."private_messages" with check (((sender_id = auth.uid()) AND (recipient_id IS NOT NULL) AND (recipient_id <> auth.uid())));
alter policy "dm: sender edits, recipient marks read" on public."private_messages" using (((sender_id = auth.uid()) OR (recipient_id = auth.uid()))) with check (((sender_id = auth.uid()) OR (recipient_id = auth.uid())));
alter policy "dm: sender deletes" on public."private_messages" using ((sender_id = auth.uid()));
alter policy "chat media: upload own folder" on storage."objects" with check (((bucket_id = 'chat-media'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
alter policy "reactions: add my own" on public."chat_reactions" with check (((user_id = auth.uid()) AND chat_can_see(scope, message_id)));
alter policy "reactions: change my own" on public."chat_reactions" using ((user_id = auth.uid())) with check (((user_id = auth.uid()) AND chat_can_see(scope, message_id)));
alter policy "reward payouts: own" on public."reward_payouts" using ((user_id = auth.uid()));
alter policy "writer_held_earnings_own_read" on public."writer_held_earnings" using ((author_id = auth.uid()));
alter policy "dm settings: members" on public."chat_dm_settings" using ((chat_in(chat_key) AND (chat_key <> 'group'::text))) with check ((chat_in(chat_key) AND (chat_key <> 'group'::text) AND (set_by = auth.uid())));
alter policy "chat prefs: mine" on public."chat_prefs" using ((user_id = auth.uid())) with check ((user_id = auth.uid()));
alter policy "chat blocks: mine" on public."chat_blocks" using ((user_id = auth.uid())) with check ((user_id = auth.uid()));
alter policy "chat reports: file my own" on public."chat_reports" with check ((reporter_id = auth.uid()));
alter policy "chat stars: mine" on public."chat_stars" using ((user_id = auth.uid())) with check (((user_id = auth.uid()) AND chat_in(chat_key)));
alter policy "chat hidden: mine" on public."chat_hidden" using ((user_id = auth.uid())) with check (((user_id = auth.uid()) AND chat_in(chat_key)));
alter policy "chat pins: set" on public."chat_pins" using ((chat_in(chat_key) AND ((chat_key <> 'group'::text) OR chat_is_admin()))) with check ((chat_in(chat_key) AND ((chat_key <> 'group'::text) OR chat_is_admin()) AND (pinned_by = auth.uid()) AND (scope =
CASE
    WHEN (chat_key = 'group'::text) THEN 'group'::text
    ELSE 'dm'::text
END)));
alter policy "poll votes: mine" on public."chat_poll_votes" using ((user_id = auth.uid())) with check (((user_id = auth.uid()) AND chat_can_see(scope, message_id)));
alter policy "community: authors change their own" on public."messages" using (((user_id = auth.uid()) OR chat_is_admin())) with check (((user_id = auth.uid()) OR chat_is_admin()));
alter policy "chat files: upload own folder" on storage."objects" with check (((bucket_id = 'chat-files'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));

-- 2
drop index if exists public.idx_airdrop_transactions_user_id;
drop index if exists public.idx_announcements_user_id;
drop index if exists public.idx_bazaar_refund_requests_requested_by;
drop index if exists public.idx_bazaar_refund_requests_resolved_by;
drop index if exists public.idx_benefactor_announcements_creator_id;
drop index if exists public.idx_chat_blocks_blocked_id;
drop index if exists public.idx_chat_pins_pinned_by;
drop index if exists public.idx_chat_poll_votes_user_id;
drop index if exists public.idx_chat_reactions_user_id;
drop index if exists public.idx_chat_reports_reported_user;
drop index if exists public.idx_chat_reports_reporter_id;
drop index if exists public.idx_comments_user_id;
drop index if exists public.idx_comments_novel_id;
drop index if exists public.idx_comments_parent_id;
drop index if exists public.idx_creator_applications_user_id;
drop index if exists public.idx_creator_schedule_tracking_creator_id;
drop index if exists public.idx_lending_rewards_book_id;
drop index if exists public.idx_lending_rewards_recipient_id;
drop index if exists public.idx_manga_user_id;
drop index if exists public.idx_manga_comments_parent_id;
drop index if exists public.idx_manga_comments_user_id;
drop index if exists public.idx_manga_comments_manga_id;
drop index if exists public.idx_manga_comments_chapter_id;
drop index if exists public.idx_manga_detail_comments_manga_id;
drop index if exists public.idx_manga_detail_comments_user_id;
drop index if exists public.idx_manga_detail_comments_parent_id;
drop index if exists public.idx_manga_interactions_manga_id;
drop index if exists public.idx_manga_interactions_user_id;
drop index if exists public.idx_manga_subscriptions_manga_id;
drop index if exists public.idx_messages_user_id;
drop index if exists public.idx_notifications_novel_id;
drop index if exists public.idx_notifications_user_id;
drop index if exists public.idx_notifications_manga_id;
drop index if exists public.idx_novel_interactions_novel_id;
drop index if exists public.idx_novels_user_id;
drop index if exists public.idx_pending_withdrawals_user_id;
drop index if exists public.idx_pioneer_creators_creator_id;
drop index if exists public.idx_private_messages_recipient_wallet;
drop index if exists public.idx_private_messages_sender_wallet;
drop index if exists public.idx_private_messages_parent_id;
drop index if exists public.idx_reading_time_sessions_novel_id;
drop index if exists public.idx_reading_time_sessions_user_id;
drop index if exists public.idx_referrals_inviter_id;
drop index if exists public.idx_referrals_invitee_id;
drop index if exists public.idx_subscriptions_user_id;
drop index if exists public.idx_unlocked_manga_chapters_chapter_id;
drop index if exists public.idx_unlocked_manga_chapters_manga_id;
drop index if exists public.idx_unlocked_story_chapters_story_id;
drop index if exists public.idx_unlocked_story_chapters_user_id;
drop index if exists public.idx_wallet_events_source_user_id;
drop index if exists public.idx_wallet_events_destination_user_id;
drop index if exists public.idx_writer_announcements_novel_id;
drop index if exists public.idx_writer_announcements_writer_id;
drop index if exists public.idx_writer_applications_user_id;

-- 3. duplicate indexes back
CREATE INDEX idx_amethyst_balances_wallet_address ON public.amethyst_balances USING btree (wallet_address);
CREATE INDEX idx_challenge_attempts_challenge_id ON public.challenge_attempts USING btree (challenge_id);
CREATE INDEX idx_challenge_attempts_session_id ON public.challenge_attempts USING btree (session_id);
CREATE INDEX idx_reading_reputation_user_id ON public.reading_reputation USING btree (user_id);
alter table pending_withdrawals add constraint pending_withdrawals_id_key UNIQUE (id);
alter table chapter_queue add constraint unique_novel_chapter UNIQUE (novel_id, chapter_number);
alter table users add constraint users_wallet_address_key UNIQUE (wallet_address);

-- 4
alter function expire_writer_subscription() reset search_path;
alter function money_event_category(text) reset search_path;
alter function money_events_set_category() reset search_path;
alter function increment_viewers_count(uuid,uuid) reset search_path;
alter function handle_updated_at() reset search_path;
alter function set_ad_watched_date() reset search_path;
alter function determine_winner() reset search_path;
alter function update_game_choice(uuid,text,text) reset search_path;
alter function get_trending_polls() reset search_path;
alter function chat_pair_key(uuid,uuid) reset search_path;
alter function chat_in(text) reset search_path;
alter function get_benefactor_leaderboard(integer) reset search_path;
alter function update_benefactor_level() reset search_path;
alter function expire_benefactor_access() reset search_path;
alter function update_schedule_tracking() reset search_path;
alter function calculate_effective_points(bigint,bigint) reset search_path;
alter function update_amethyst_balance(uuid,text) reset search_path;
alter function get_amethyst_balance(uuid) reset search_path;
alter function increment_amethyst_balance(uuid,bigint) reset search_path;
alter function calculate_reading_reputation_score(uuid) reset search_path;
alter function get_user_tier(integer) reset search_path;
alter function update_user_reputation(uuid,integer,integer,boolean) reset search_path;
alter function update_reputation_on_session_complete() reset search_path;
alter function update_reputation_score() reset search_path;
alter function update_updated_at_column() reset search_path;
alter function increment_post_likes(uuid) reset search_path;
alter function decrement_post_likes(uuid) reset search_path;
alter function increment_comment_likes(uuid) reset search_path;
alter function decrement_comment_likes(uuid) reset search_path;
alter function increment_post_comments(uuid) reset search_path;
alter function decrement_post_comments(uuid) reset search_path;
alter function calculate_post_score(uuid,uuid,timestamp with time zone) reset search_path;
alter function get_personalized_feed(uuid,integer,integer) reset search_path;
alter function get_novel_with_views(uuid) reset search_path;
alter function debit_smp(uuid,numeric) reset search_path;
alter function credit_smp(uuid,numeric) reset search_path;
alter function check_daily_withdrawal_limit(uuid,numeric) reset search_path;
alter function update_withdrawal_status(uuid,text,text,text) reset search_path;
alter function update_feed_posts_updated_at() reset search_path;
alter function award_amethyst(uuid,bigint,character varying,character varying,jsonb) reset search_path;
alter function award_points(uuid,bigint,character varying,character varying,jsonb) reset search_path;
alter function points_period_start(text) reset search_path;
alter function feed_guard_counts() reset search_path;
alter function chat_dm_before_update() reset search_path;
alter function reward_cycle_epoch() reset search_path;
alter function reward_cycle_at(timestamp with time zone) reset search_path;

commit;
