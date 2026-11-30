-- ════════════════════════════════════════════════════════════════════════
-- 10-DAY REWARD CYCLES (replaces the weekly reward)
--
--   · Cycles run 10 days, midnight to midnight Lagos time (WAT), starting
--     1 Dec 2026 00:00 WAT. Points are the points_ledger rows earned inside the
--     cycle — nothing is ever reset.
--   · Each cycle shares the pool (settings.reward_pool_10d, in SMP):
--       share = pool × my points ÷ everyone's points  (+ anything carried over)
--   · Shares under 1,000 SMP, and shares of readers without a wallet, roll over
--     into their next cycle instead of being sent.
--   · A daily job (00:05 WAT) closes finished cycles and splits the payouts into
--     batches of 8 transfers. A co-founder signs each batch in their own wallet
--     (Admin → Payouts); reader-actions checks the transfers on-chain before
--     marking anyone paid. No server keypair holds reward funds.
--
-- Safe to run more than once.
-- ════════════════════════════════════════════════════════════════════════
begin;

-- ── 1. tables ─────────────────────────────────────────────────────────────
create table if not exists public.reward_cycles (
  cycle_no     integer primary key,
  starts_at    timestamptz not null,
  ends_at      timestamptz not null,
  pool_smp     numeric not null,
  total_points bigint not null default 0,
  readers      integer not null default 0,
  status       text not null default 'ready' check (status in ('ready', 'paid')),
  closed_at    timestamptz not null default now()
);

create table if not exists public.reward_payouts (
  id             bigint generated always as identity primary key,
  cycle_no       integer not null references public.reward_cycles (cycle_no),
  user_id        uuid not null,
  wallet_address text,
  points         bigint not null default 0,
  amount_smp     numeric not null,             -- this cycle's share + what was carried in
  status         text not null check (status in ('pending', 'paid', 'rolled_over', 'carried')),
  batch_no       integer,
  tx_sig         text,
  paid_at        timestamptz,
  unique (cycle_no, user_id)
);
create index if not exists reward_payouts_user on public.reward_payouts (user_id, status);
create index if not exists reward_payouts_batch on public.reward_payouts (cycle_no, batch_no) where status = 'pending';

alter table public.reward_cycles enable row level security;
alter table public.reward_payouts enable row level security;
revoke all on public.reward_cycles, public.reward_payouts from anon, authenticated;
grant select on public.reward_cycles to authenticated;
drop policy if exists "reward cycles: everyone" on public.reward_cycles;
create policy "reward cycles: everyone" on public.reward_cycles for select to authenticated using (true);
grant select on public.reward_payouts to authenticated;
drop policy if exists "reward payouts: own" on public.reward_payouts;
create policy "reward payouts: own" on public.reward_payouts for select to authenticated using (user_id = auth.uid());

-- ── 2. cycle maths ────────────────────────────────────────────────────────
create or replace function public.reward_cycle_epoch() returns timestamptz
language sql immutable as $$ select timestamptz '2026-12-01 00:00:00+01' $$;

create or replace function public.reward_cycle_at(p_at timestamptz default now())
returns table (cycle_no integer, starts_at timestamptz, ends_at timestamptz)
language sql stable as $$
  select n, e + n * interval '10 days', e + (n + 1) * interval '10 days'
  from (select public.reward_cycle_epoch() as e) x,
  lateral (select floor(extract(epoch from (p_at - x.e)) / 864000)::integer as n) y
$$;

-- Pool per cycle in SMP (Admin → Payouts sets it). 0 = not set yet.
create or replace function public.reward_pool_10d() returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select case when value ~ '^[0-9]+(\.[0-9]+)?$' then value::numeric end
                   from settings where key = 'reward_pool_10d' limit 1), 0)
$$;

-- ── 3. what readers see (live) ────────────────────────────────────────────
create or replace function public.get_reward_board()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  c record;
  pool numeric := public.reward_pool_10d();
  tot bigint := 0;
  n integer := 0;
  me uuid;
  mine bigint := 0;
  my_rank bigint := null;
  carry numeric := 0;
  top jsonb := '[]'::jsonb;
  last jsonb := null;
  started boolean;
begin
  select * into c from public.reward_cycle_at(now());
  started := c.cycle_no >= 0;
  if not started then
    c.cycle_no := 0;
    c.starts_at := public.reward_cycle_epoch();
    c.ends_at := c.starts_at + interval '10 days';
  end if;

  me := coalesce((select id from users where id = auth.uid()), public.my_user_id_by_email());

  if started then
    with pts as (
      select user_id, sum(points)::bigint as p from points_ledger
      where created_at >= c.starts_at and created_at < c.ends_at
      group by user_id having sum(points) > 0
    ),
    ranked as (select user_id, p, rank() over (order by p desc) as r from pts)
    select coalesce(sum(p), 0), count(*),
           coalesce(max(p) filter (where user_id = me), 0),
           max(r) filter (where user_id = me),
           coalesce((select jsonb_agg(jsonb_build_object('user_id', t.user_id, 'name', u.name, 'image', u.image, 'points', t.p, 'rank', t.r)
                                      order by t.p desc, u.name)
                     from (select * from ranked order by p desc limit 100) t join users u on u.id = t.user_id), '[]'::jsonb)
    into tot, n, mine, my_rank, top
    from ranked;
  end if;

  if me is not null then
    select coalesce(sum(amount_smp), 0) into carry from reward_payouts where user_id = me and status = 'rolled_over';
    select jsonb_build_object('cycle_no', p.cycle_no, 'amount_smp', p.amount_smp, 'status', p.status, 'tx_sig', p.tx_sig)
      into last from reward_payouts p where p.user_id = me and p.status in ('pending', 'paid')
      order by p.cycle_no desc limit 1;
  end if;

  return jsonb_build_object(
    'started', started,
    'cycle_no', c.cycle_no,
    'starts_at', c.starts_at,
    'ends_at', c.ends_at,
    'pool_smp', pool,
    'total_points', tot,
    'readers', n,
    'min_payout_smp', 1000,
    'top', top,
    'me', case when me is null then null else jsonb_build_object(
      'points', mine, 'rank', my_rank, 'carry_smp', carry, 'last_payout', last) end
  );
end $$;
revoke all on function public.get_reward_board() from public;
grant execute on function public.get_reward_board() to anon, authenticated;

-- ── 4. closing a cycle (daily job) ────────────────────────────────────────
create or replace function public.close_due_reward_cycles()
returns integer
language plpgsql security definer set search_path = public as $$
declare
  cur integer;
  k integer;
  s timestamptz;
  e timestamptz;
  pool numeric;
  tot bigint;
  n integer;
  closed integer := 0;
begin
  select cycle_no into cur from public.reward_cycle_at(now());
  if cur is null or cur < 1 then return 0; end if;
  pool := public.reward_pool_10d();
  if pool <= 0 then
    raise warning 'reward pool not set (settings.reward_pool_10d) — cycles stay open until it is';
    return 0;
  end if;

  for k in 0 .. cur - 1 loop
    continue when exists (select 1 from reward_cycles where cycle_no = k);
    s := public.reward_cycle_epoch() + k * interval '10 days';
    e := s + interval '10 days';

    create temp table if not exists _cycle_pts (user_id uuid primary key, p bigint) on commit drop;
    truncate _cycle_pts;
    insert into _cycle_pts
      select user_id, sum(points) from points_ledger
      where created_at >= s and created_at < e
      group by user_id having sum(points) > 0;
    select coalesce(sum(p), 0), count(*) into tot, n from _cycle_pts;

    insert into reward_cycles (cycle_no, starts_at, ends_at, pool_smp, total_points, readers, status)
    values (k, s, e, pool, tot, n, 'ready');

    -- carried-over amounts join this cycle's share (and are marked as used)
    create temp table if not exists _cycle_carry (user_id uuid primary key, c numeric) on commit drop;
    truncate _cycle_carry;
    insert into _cycle_carry
      select user_id, sum(amount_smp) from reward_payouts where status = 'rolled_over' group by user_id;
    update reward_payouts set status = 'carried' where status = 'rolled_over';

    insert into reward_payouts (cycle_no, user_id, wallet_address, points, amount_smp, status)
    select k, x.user_id, u.wallet_address, coalesce(p.p, 0), x.amt,
           case when u.wallet_address is not null and x.amt >= 1000 then 'pending' else 'rolled_over' end
    from (
      select coalesce(p.user_id, cc.user_id) as user_id,
             round(coalesce(case when tot > 0 then pool * p.p / tot end, 0) + coalesce(cc.c, 0), 6) as amt
      from _cycle_pts p full join _cycle_carry cc on cc.user_id = p.user_id
    ) x
    join users u on u.id = x.user_id
    left join _cycle_pts p on p.user_id = x.user_id
    where x.amt > 0;

    -- batches of 8 transfers (one signature + one fee each)
    update reward_payouts r set batch_no = b.bn
    from (select id, ((row_number() over (order by amount_smp desc, id)) - 1) / 8 as bn
          from reward_payouts where cycle_no = k and status = 'pending') b
    where r.id = b.id;

    update reward_cycles set status = 'paid'
    where cycle_no = k and not exists (select 1 from reward_payouts where cycle_no = k and status = 'pending');
    closed := closed + 1;
  end loop;
  return closed;
end $$;
revoke all on function public.close_due_reward_cycles() from public, anon, authenticated;

-- ── 5. admins hear about it (push-events: reward_cycles handler) ──────────
do $$
begin
  if exists (select 1 from pg_proc where proname = 'push_event') then
    drop trigger if exists push_event_ins on public.reward_cycles;
    create trigger push_event_ins after insert on public.reward_cycles
      for each row execute function public.push_event();
  end if;
end $$;

-- ── 6. daily job, 00:05 Lagos time ────────────────────────────────────────
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('reward-cycles-close') where exists (select 1 from cron.job where jobname = 'reward-cycles-close');
    perform cron.schedule('reward-cycles-close', '5 23 * * *', $job$ select public.close_due_reward_cycles() $job$);
  end if;
end $$;

commit;

-- Set the pool (SMP per 10 days) — also possible from Admin → Payouts:
--   insert into settings (key, value) values ('reward_pool_10d', '2857143')
--   on conflict (key) do update set value = excluded.value;
-- Check:
--   select public.get_reward_board();
--   select * from cron.job where jobname = 'reward-cycles-close';
