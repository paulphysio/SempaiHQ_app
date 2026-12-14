-- ════════════════════════════════════════════════════════════════════════
-- Kaiji tournaments: one table at a time per size / entry.
--
-- Found by the load test (72 players joining at once): when a table filled,
-- every join that was waiting on it saw "no open table" and each opened a NEW
-- one at the same moment, so players were split across tables that never
-- filled (24 / 24 / 23 / 1 instead of 24 / 24 / 24). Two friends joining at the
-- same instant when no table exists hit the same thing.
--
-- Fix: joins for the same size + entry + token now take turns (a transaction
-- advisory lock, released automatically at the end of each join). Joins for
-- other table types are not slowed down. Same signature and result as before.
-- Safe to re-run.
-- ════════════════════════════════════════════════════════════════════════
begin;

create or replace function public.kaiji_tourney_seat(
  p_wallet text, p_token text, p_sig text, p_size int, p_entry bigint, p_mint text
) returns table (tourney_id uuid, seats int, full_now boolean)
language plpgsql security definer set search_path = public as $$
declare t public.kaiji_tourneys; n int;
begin
  -- one join at a time for this kind of table
  perform pg_advisory_xact_lock(hashtextextended('kaiji_seat:' || p_size || ':' || p_entry || ':' || p_mint, 0));

  select * into t from kaiji_tourneys
   where status = 'open' and size = p_size and entry = p_entry and mint = p_mint and expires_at > now()
     and not exists (select 1 from kaiji_tourney_players x where x.tourney_id = kaiji_tourneys.id and x.wallet = p_wallet and x.left_at is null)
   order by created_at
   limit 1
   for update;
  if not found then
    insert into kaiji_tourneys (size, entry, mint) values (p_size, p_entry, p_mint) returning * into t;
  end if;
  insert into kaiji_tourney_players (tourney_id, wallet, token, deposit_sig)
  values (t.id, p_wallet, p_token, p_sig);
  select count(*) into n from kaiji_tourney_players where kaiji_tourney_players.tourney_id = t.id and left_at is null;
  if n >= t.size then
    update kaiji_tourneys set status = 'running', started_at = now(), updated_at = now() where id = t.id and status = 'open';
  end if;
  return query select t.id, n, n >= t.size;
end $$;
revoke all on function public.kaiji_tourney_seat(text, text, text, int, bigint, text) from public, anon, authenticated;
grant execute on function public.kaiji_tourney_seat(text, text, text, int, bigint, text) to service_role;

commit;
