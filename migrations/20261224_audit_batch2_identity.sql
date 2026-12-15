-- ════════════════════════════════════════════════════════════════════════
-- Database audit, batch 2 (2026-12-16): you can't claim someone else's email or wallet.
--
-- Before: a signed-in user could
--   · set users.email to any address (the profile screen saves whatever is typed). Parts
--     of the app and website find accounts by email, so this could hijack a lookup or
--     block the real owner from signing up later;
--   · set users.wallet_address to a wallet saved on ANOTHER account (user_wallets), or add
--     another account's wallet to their own user_wallets. Paid chapters are checked by
--     wallet, so this could unlock someone else's purchases.
-- (Each table already refuses exact duplicates; the gap was across the two tables, and
--  emails that were never registered.)
--
-- Now, for changes made from the app / website (not the server or the SQL editor):
--   · email can only be set to the email you signed in with (admins can set any);
--     anything else is quietly ignored, so the profile still saves.
--   · users.wallet_address can't be a wallet that belongs to another account — quietly
--     ignored the same way.
--   · user_wallets: adding / switching to another account's wallet is refused.
-- Undo: migrations/20261224_audit_batch2_identity_rollback.sql
-- ════════════════════════════════════════════════════════════════════════
begin;

-- Does this wallet belong to an account other than p_user? (sees every account)
create or replace function public.wallet_taken_by_other(p_wallet text, p_user uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(p_wallet, '') <> '' and (
    exists (select 1 from users u where u.wallet_address = p_wallet and u.id is distinct from p_user)
    or exists (select 1 from user_wallets w where w.address = p_wallet and w.user_id is distinct from p_user)
  );
$$;
revoke all on function public.wallet_taken_by_other(text, uuid) from public;
-- the checks below run as the person making the change, so they need to be able to call it
-- (it only answers yes/no; which wallet belongs to which profile is already public)
grant execute on function public.wallet_taken_by_other(text, uuid) to anon, authenticated;

-- Runs as the caller (so it knows who is asking); only app / website requests are checked.
create or replace function public.guard_user_identity()
returns trigger
language plpgsql set search_path = public as $$
declare
  signed_in_email text := lower(nullif(coalesce(auth.jwt() ->> 'email', ''), ''));
begin
  if current_user not in ('anon', 'authenticated') or coalesce(public.is_admin(), false) then
    return new;
  end if;

  -- email: only your own sign-in email
  if tg_op = 'INSERT' then
    if new.email is not null and lower(new.email) is distinct from signed_in_email then
      new.email := signed_in_email;
    end if;
  elsif new.email is distinct from old.email
        and (new.email is null or lower(new.email) is distinct from signed_in_email) then
    new.email := old.email;
  end if;

  -- wallet: not one that belongs to another account
  if (tg_op = 'INSERT' or new.wallet_address is distinct from old.wallet_address)
     and public.wallet_taken_by_other(new.wallet_address, new.id) then
    new.wallet_address := case when tg_op = 'INSERT' then null else old.wallet_address end;
  end if;
  return new;
end $$;

drop trigger if exists guard_user_identity on public.users;
create trigger guard_user_identity before insert or update on public.users
  for each row execute function public.guard_user_identity();

create or replace function public.guard_wallet_owner()
returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user not in ('anon', 'authenticated') or coalesce(public.is_admin(), false) then
    return new;
  end if;
  if (tg_op = 'INSERT' or new.address is distinct from old.address)
     and public.wallet_taken_by_other(new.address, new.user_id) then
    raise exception 'This wallet belongs to another account' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists guard_wallet_owner on public.user_wallets;
create trigger guard_wallet_owner before insert or update on public.user_wallets
  for each row execute function public.guard_wallet_owner();

commit;
