-- ════════════════════════════════════════════════════════════════════════
-- EVERY TRANSACTION IN THE DAO FEED, AND A NOTIFICATION TO WHOEVER IT AFFECTS
--
-- 1. money_events gets a `category` (filled in by the database itself, so
--    every writer — old app versions included — lands in the right tab) and
--    a `recipient_user_id` (the person on the other side: writer, winner …).
--
--       reading   chapter/manga unlocks, manga subs, ad unlocks, HQ Pass
--       creators  badges, writer subscriptions, tips, Pioneer/Seeker badges,
--                 held earnings paid out
--       bazaar    purchases, lends, refund requests / approvals / declines
--       kaiji     deposits, payouts, refunds, fees, fee swaps
--       wallet    sends, swaps, cash-out links, wallet upgrades, dApp txs
--       treasury  withdrawals, reward payouts, reward pool decisions,
--                 lending rewards
--       points    every points award (own tab — not mixed into money)
--
-- 2. Things that were never logged are logged by triggers on the tables
--    that already record them (whatever saves them):
--       points_ledger        → points_<source>
--       ad_based_unlocks     → ad_unlock
--       pioneer_creators     → pioneer_badge
--       bazaar_refund_requests → bazaar_refund_request / bazaar_refund / bazaar_refund_declined
--       reward_payouts (paid)  → reward_payout   (one per winner)
--       writer_held_earnings (paid) → held_earnings_paid
--       lending_rewards (paid) → lending_reward
--
-- 3. A new money_events row is handed to the push-events function, which
--    sends the receipt / "you earned" notifications (bell + phone).
--    Reading/comment points don't call it (they would be thousands a day);
--    referral points do.
--
-- Every trigger here swallows its own errors: logging must never block a
-- payment, a points award or a refund. Safe to re-run.
-- Run AFTER deploying the new push-events function (otherwise new rows are
-- simply not notified — nothing breaks).
-- ════════════════════════════════════════════════════════════════════════
begin;

-- ── 1. columns ────────────────────────────────────────────────────────────
alter table public.money_events add column if not exists category text;
alter table public.money_events add column if not exists recipient_user_id uuid;
create index if not exists money_events_category_idx on public.money_events (category, created_at desc);
create index if not exists money_events_user_idx on public.money_events (user_id, created_at desc);

create or replace function public.money_event_category(t text) returns text
language sql immutable as $$
  select case
    when t like 'points\_%' then 'points'
    when t in ('chapter_unlock', 'manga_unlock', 'manga_subscription', 'ad_unlock', 'hq_pass') then 'reading'
    when t in ('badge_purchase', 'writer_subscription', 'creator_tip', 'pioneer_badge', 'seeker_badge',
               'held_earnings_paid') then 'creators'
    when t like 'bazaar\_%' then 'bazaar'
    when t like 'kaiji\_%' then 'kaiji'
    when t in ('token_send', 'jupiter_swap', 'cashout_link', 'cashout_cancel', 'wallet_move', 'dapp_tx', 'transfer') then 'wallet'
    when t in ('withdrawal', 'reward_payout', 'reward_pool_set', 'reward_carry_over', 'reward_batch_paid',
               'lending_reward', 'weekly_reward', 'kaito_reward', 'airdrop') then 'treasury'
    else 'other'
  end
$$;

create or replace function public.money_events_set_category() returns trigger
language plpgsql as $$
begin
  new.category := coalesce(nullif(new.category, ''), public.money_event_category(new.event_type));
  return new;
end $$;

drop trigger if exists money_events_category on public.money_events;
create trigger money_events_category before insert on public.money_events
  for each row execute function public.money_events_set_category();

update public.money_events set category = public.money_event_category(event_type) where category is null;

-- ── 2. notify: new row → push-events (see migrations/20261207_push_events.sql) ──
drop trigger if exists push_event_ins on public.money_events;
create trigger push_event_ins after insert on public.money_events
  for each row when (new.category <> 'points' or new.event_type = 'points_referral')
  execute function public.push_event();

-- ── 3. points → feed ──────────────────────────────────────────────────────
create or replace function public.money_feed_points() returns trigger
language plpgsql security definer set search_path = public as $$
declare w text;
begin
  select wallet_address into w from users where id = new.user_id;
  insert into money_events (event_type, direction, asset, amount, wallet, user_id, recipient_user_id, title, detail, meta)
  values (
    'points_' || coalesce(nullif(new.source, ''), 'activity'),
    case when new.points < 0 then 'out' else 'in' end,
    'PTS', abs(new.points), w, new.user_id, new.user_id,
    case new.source
      when 'chapter_read'   then 'Reading points'
      when 'comment_reward' then 'Comment points'
      when 'referral'       then 'Referral bonus'
      when 'chapter_unlock' then 'Unlock bonus'
      when 'carried_over'   then 'Points carried over'
      when 'activity'       then 'Activity points'
      else initcap(replace(new.source, '_', ' '))
    end,
    null,
    jsonb_build_object('ledger_id', new.id, 'source', new.source)
  );
  return new;
exception when others then
  raise warning 'money_feed_points: %', sqlerrm;
  return new;
end $$;

-- ── 4. ad unlock → feed (the writer hears about it in their bell) ─────────
create or replace function public.money_feed_ad_unlock() returns trigger
language plpgsql security definer set search_path = public as $$
declare w text; nv record;
begin
  select wallet_address into w from users where id = new.user_id;
  select id, user_id, title into nv from novels where id = new.novel_id;
  insert into money_events (event_type, direction, asset, amount, usd_value, wallet, user_id, recipient_user_id, title, detail, meta)
  values ('ad_unlock', 'in', 'FREE', 0, 0, w, new.user_id, nv.user_id,
          'Chapter ' || new.chapter_number || ' unlocked with an ad',
          left(coalesce(nv.title, ''), 120),
          jsonb_build_object('novel_id', new.novel_id, 'chapter', new.chapter_number));
  return new;
exception when others then
  raise warning 'money_feed_ad_unlock: %', sqlerrm;
  return new;
end $$;

-- ── 5. Pioneer (a reader opened a creator's token account) → feed ─────────
create or replace function public.money_feed_pioneer() returns trigger
language plpgsql security definer set search_path = public as $$
declare w text; cw text;
begin
  select wallet_address into w from users where id = new.user_id;
  select wallet_address into cw from users where id = new.creator_id;
  insert into money_events (event_type, direction, asset, amount, wallet, counterparty, user_id, recipient_user_id, title, meta)
  values ('pioneer_badge', 'in', 'BADGE', null, w, cw, new.user_id, new.creator_id,
          'Pioneer badge', jsonb_build_object('creator_id', new.creator_id));
  return new;
exception when others then
  raise warning 'money_feed_pioneer: %', sqlerrm;
  return new;
end $$;

-- ── 6. Bazaar refunds → feed ──────────────────────────────────────────────
create or replace function public.money_feed_refund() returns trigger
language plpgsql security definer set search_path = public as $$
declare p record; b record; actor uuid; other uuid; et text; ttl text; w text;
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then return new; end if;
  select id, book_id, buyer_id, buyer_wallet, currency, author_amount, platform_amount, price_usd, tx_signature
    into p from bazaar_purchases where id = new.purchase_id;
  if p.id is null then return new; end if;
  select id, title, author_id into b from bazaar_books where id = p.book_id;

  if tg_op = 'INSERT' then
    et := 'bazaar_refund_request';
    actor := new.requested_by;
    -- the other side: the author when the buyer asks, otherwise the buyer
    other := case when new.requested_by = p.buyer_id then b.author_id else p.buyer_id end;
    ttl := 'Refund requested';
  elsif new.status = 'approved' then
    et := 'bazaar_refund';
    actor := new.resolved_by;
    other := p.buyer_id;
    ttl := 'Refund approved';
  elsif new.status = 'rejected' then
    et := 'bazaar_refund_declined';
    actor := new.resolved_by;
    other := p.buyer_id;
    ttl := 'Refund declined';
  else
    return new;
  end if;

  select wallet_address into w from users where id = actor;
  insert into money_events (event_type, direction, asset, amount, usd_value, wallet, counterparty, user_id, recipient_user_id, title, detail, tx_sig, meta)
  values (et, case when et = 'bazaar_refund' then 'out' else 'in' end,
          coalesce(p.currency, 'USDC'),
          nullif(coalesce(p.author_amount, 0) + coalesce(p.platform_amount, 0), 0),
          p.price_usd, w, p.buyer_wallet, actor, other,
          ttl || ': ' || left(coalesce(b.title, 'a book'), 80),
          left(case when tg_op = 'INSERT' then coalesce(new.reason, '') else coalesce(new.resolution_note, '') end, 240),
          null,
          jsonb_build_object('refund_id', new.id, 'purchase_id', p.id, 'book_id', p.book_id,
                             'buyer_id', p.buyer_id, 'author_id', b.author_id, 'purchase_sig', p.tx_signature));
  return new;
exception when others then
  raise warning 'money_feed_refund: %', sqlerrm;
  return new;
end $$;

-- ── 7. 10-day reward paid → one feed row per winner ──────────────────────
create or replace function public.money_feed_reward_payout() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into money_events (event_type, direction, asset, amount, wallet, user_id, recipient_user_id, title, detail, tx_sig, meta)
  values ('reward_payout', 'out', 'SMP', new.amount_smp, new.wallet_address, new.user_id, new.user_id,
          '10-day reading reward', 'Cycle ' || new.cycle_no || ' · ' || new.points || ' points',
          new.tx_sig, jsonb_build_object('cycle_no', new.cycle_no, 'batch_no', new.batch_no, 'payout_id', new.id));
  return new;
exception when others then
  raise warning 'money_feed_reward_payout: %', sqlerrm;
  return new;
end $$;

-- ── 8. writer's held earnings paid → feed ─────────────────────────────────
create or replace function public.money_feed_held_paid() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into money_events (event_type, direction, asset, amount, wallet, counterparty, user_id, recipient_user_id, title, detail, tx_sig, meta)
  values ('held_earnings_paid', 'out', new.currency,
          new.amount_raw / power(10, case when new.currency = 'SOL' then 9 else 6 end),
          new.author_wallet, new.reader_wallet, new.author_id, new.author_id,
          'Held writer earnings paid', null, new.paid_signature,
          jsonb_build_object('held_id', new.id, 'novel_id', new.novel_id, 'payment_sig', new.payment_signature));
  return new;
exception when others then
  raise warning 'money_feed_held_paid: %', sqlerrm;
  return new;
end $$;

-- ── 9. monthly lending reward paid → feed ─────────────────────────────────
create or replace function public.money_feed_lending_reward() returns trigger
language plpgsql security definer set search_path = public as $$
declare t text;
begin
  select title into t from bazaar_books where id = new.book_id;
  insert into money_events (event_type, direction, asset, amount, wallet, user_id, recipient_user_id, title, detail, tx_sig, meta)
  values ('lending_reward', 'out', 'SMP', new.amount_smp, new.wallet, new.recipient_id, new.recipient_id,
          'Lending reward #' || new.rank || ': ' || left(coalesce(t, 'a book'), 80),
          new.borrows || ' borrows in ' || new.period, new.tx_signature,
          jsonb_build_object('book_id', new.book_id, 'period', new.period, 'rank', new.rank));
  return new;
exception when others then
  raise warning 'money_feed_lending_reward: %', sqlerrm;
  return new;
end $$;

revoke all on function public.money_feed_points(), public.money_feed_ad_unlock(), public.money_feed_pioneer(),
  public.money_feed_refund(), public.money_feed_reward_payout(), public.money_feed_held_paid(),
  public.money_feed_lending_reward() from public, anon, authenticated;

-- ── 10. attach (each only if its table exists) ────────────────────────────
do $$
begin
  if to_regclass('public.points_ledger') is not null then
    drop trigger if exists money_feed on public.points_ledger;
    create trigger money_feed after insert on public.points_ledger
      for each row execute function public.money_feed_points();
  end if;
  if to_regclass('public.ad_based_unlocks') is not null then
    drop trigger if exists money_feed on public.ad_based_unlocks;
    create trigger money_feed after insert on public.ad_based_unlocks
      for each row execute function public.money_feed_ad_unlock();
  end if;
  if to_regclass('public.pioneer_creators') is not null then
    drop trigger if exists money_feed on public.pioneer_creators;
    create trigger money_feed after insert on public.pioneer_creators
      for each row execute function public.money_feed_pioneer();
  end if;
  if to_regclass('public.bazaar_refund_requests') is not null then
    drop trigger if exists money_feed on public.bazaar_refund_requests;
    create trigger money_feed after insert or update of status on public.bazaar_refund_requests
      for each row execute function public.money_feed_refund();
  end if;
  if to_regclass('public.reward_payouts') is not null then
    drop trigger if exists money_feed on public.reward_payouts;
    create trigger money_feed after update of status on public.reward_payouts
      for each row when (new.status = 'paid' and old.status is distinct from 'paid')
      execute function public.money_feed_reward_payout();
  end if;
  if to_regclass('public.writer_held_earnings') is not null then
    drop trigger if exists money_feed on public.writer_held_earnings;
    create trigger money_feed after update of status on public.writer_held_earnings
      for each row when (new.status = 'paid' and old.status is distinct from 'paid')
      execute function public.money_feed_held_paid();
  end if;
  if to_regclass('public.lending_rewards') is not null then
    drop trigger if exists money_feed on public.lending_rewards;
    create trigger money_feed after update of status on public.lending_rewards
      for each row when (new.status = 'paid' and old.status is distinct from 'paid')
      execute function public.money_feed_lending_reward();
  end if;
end $$;

-- ── 11. totals per tab for the DAO screen (public, like the feed) ─────────
create or replace function public.money_feed_totals(p_category text default null)
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'count', count(*),
    'volume_usd', coalesce(sum(usd_value) filter (where category <> 'points'), 0),
    'points', coalesce(sum(amount) filter (where category = 'points' and direction = 'in'), 0),
    'last_24h', count(*) filter (where created_at >= now() - interval '24 hours')
  )
  from money_events
  where case
    when p_category is null or p_category = 'all' then category <> 'points'
    else category = p_category
  end
$$;
grant execute on function public.money_feed_totals(text) to anon, authenticated;

commit;

-- ── Rollback ──────────────────────────────────────────────────────────────
-- drop trigger if exists push_event_ins on public.money_events;
-- drop trigger if exists money_events_category on public.money_events;
-- drop trigger if exists money_feed on public.points_ledger;
-- drop trigger if exists money_feed on public.ad_based_unlocks;
-- drop trigger if exists money_feed on public.pioneer_creators;
-- drop trigger if exists money_feed on public.bazaar_refund_requests;
-- drop trigger if exists money_feed on public.reward_payouts;
-- drop trigger if exists money_feed on public.writer_held_earnings;
-- drop trigger if exists money_feed on public.lending_rewards;
-- (the two new columns can stay; they are unused by older code)
