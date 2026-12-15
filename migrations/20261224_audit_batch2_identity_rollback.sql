-- Undo for 20261224_audit_batch2_identity.sql
begin;
drop trigger if exists guard_user_identity on public.users;
drop trigger if exists guard_wallet_owner on public.user_wallets;
drop function if exists public.guard_user_identity();
drop function if exists public.guard_wallet_owner();
drop function if exists public.wallet_taken_by_other(text, uuid);
commit;
