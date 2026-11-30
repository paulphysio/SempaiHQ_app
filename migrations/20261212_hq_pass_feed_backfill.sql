-- Show HQ Access Pass payments made before 30 Nov 2026 in the DAO money feed.
-- (From now on reader-actions → hq_pass_buy adds each one as it happens.)
-- Safe to run more than once: a pass already in the feed (same tx) is skipped.
insert into public.money_events (event_type, direction, asset, amount, usd_value, wallet, counterparty, user_id, title, detail, tx_sig, meta, created_at)
select 'hq_pass', 'in', p.currency, p.amount, p.usd, p.wallet,
       '71fLWcS1rvkfyYZvBjHUwHZQbcenk5Bdj2ebXBsgfZzD', p.user_id,
       'HQ Access Pass', '30 days', p.tx_signature,
       jsonb_build_object('expires_at', p.expires_at, 'backfilled', true), p.created_at
from public.hq_passes p
where not exists (select 1 from public.money_events e where e.tx_sig = p.tx_signature);
