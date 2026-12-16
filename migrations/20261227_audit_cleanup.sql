-- ════════════════════════════════════════════════════════════════════════
-- Database audit, clean-up (2026-12-16).
--
-- 1. View counts: increment_novel_view(novel_id, user_id) trusted whatever user id it was
--    given, so anyone could bump a novel's readers with made-up ids. It now counts the
--    signed-in reader only (the user_id argument is ignored; kept so the app and website
--    don't need changing). No abuse found: all 867 existing entries are real accounts.
--    increment_viewers_count (same flaw, unused) can no longer be called by the public.
-- 2. NFT keys: the 20 secret keys in nfts were publicly readable until batch 1. Checked
--    on-chain: none was ever used (no SOL, no account, no transactions). Leaked keys must
--    never be used, so each secret is replaced with "revoked-…:<its public address>".
--    Not undoable on purpose — mint new NFTs with fresh keys.
-- 3. Old backup tables from the November security work (_p3_*, _p4_*, _uid_fix_map) are
--    dropped. A full copy was saved first to C:\Users\obinn\sempai-db-backups\.
-- (pgjwt, unused, was removed separately so Postgres can be upgraded.)
-- ════════════════════════════════════════════════════════════════════════
begin;

-- 1. view counts
create or replace function public.increment_novel_view(novel_id uuid, user_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := public.reader_me();
begin
  if me is null or not exists (select 1 from novels n where n.id = increment_novel_view.novel_id) then
    return;
  end if;
  if not exists (select 1 from novel_interactions i where i.user_id = me and i.novel_id = increment_novel_view.novel_id) then
    update novels set viewers_count = coalesce(viewers_count, 0) + 1 where id = increment_novel_view.novel_id;
    insert into novel_interactions (id, user_id, novel_id, read_count, last_read_at)
    values (gen_random_uuid(), me, increment_novel_view.novel_id, 1, now());
  end if;
end $$;
revoke all on function public.increment_novel_view(uuid, uuid) from public, anon;
grant execute on function public.increment_novel_view(uuid, uuid) to authenticated;
revoke all on function public.increment_viewers_count(uuid, uuid) from public, anon, authenticated;

-- 2. revoke the leaked NFT keys
update public.nfts set keypair = 'revoked-leaked-2026-12-16:YtMvfdqa8BK4nx5ExesCaeB6QF2BoopkQf8J3AiKbas' where id = 1 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:yp4JhLW5QXqNWNvWzzifL6Z9Rm9gKoZt5cBgYeWd63s' where id = 2 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:QKT98U2QrXwaLWVHQDJ629PnuyRc71c1LeADpke3tMs' where id = 3 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:mwe92zhDvwodWeBXfSaFZbR1QD4bDHYAwPwJ8LdP3Qs' where id = 4 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:13fhnvLSGHG3RbReEp4NFgWLVBTDuGBM4siqEieEgFUs' where id = 5 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:8mePzjgCMoKquyG9kiay5pDPVWpeKJf4b122LHCnDts' where id = 6 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:octNpJEhQk8udZ7rJ8eVjm6rx3QtV4Keoo9c5x3jsgs' where id = 7 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:gdas3ZyLkCxB9kasTbbh2mKJk6pNMQys6kY96MfvCJs' where id = 8 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:wtJ9jsP4tFzQMaWcGpY6LCBRr4YDrbrAU5nFBR9MYns' where id = 9 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:BV1zre1f4FstsL7VykDFHsmFEVPqq7GoYab79f26nBs' where id = 10 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:ARziWXBLHBM9nfSAeQL969g5Wr5nsMiTTgx2adT2hGs' where id = 11 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:iZBmzYERBD5b5icJeEtxdZBquYcJ8iWT52N1U61L2bs' where id = 12 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:nimgPhomhscpTHNgSFggGaP3dQdekTikpgvg2CgJsys' where id = 13 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:y7arpQi5NGXwSGufhvVEwwELirgEYtPRcaAYHEkKprs' where id = 14 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:XzeQg8qtKukb3iGLyNWeNstQsTjC3qQ3hiKLDiQex6s' where id = 15 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:z57atihTmK1VLnX8NfCpTHh34FGfofWvq5wnyj2oYrs' where id = 16 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:HQ22NkuU2u1uLwrRaG6JDj4dnXMMeKzSPSNRzDiHJTs' where id = 17 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:73R6dNhEhBRTCpteLpFrPoabj23s9wnHg2dGuYDf91s' where id = 18 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:m2pFYKT7BKtpKLZYNQ5GLAaiyMuDUPfvMPqYJzXi4ps' where id = 19 and keypair not like 'revoked%';
update public.nfts set keypair = 'revoked-leaked-2026-12-16:zTG3UfnJkvtHMLeo4UtAj2zHSToSHwk1EeNDvwomnts' where id = 20 and keypair not like 'revoked%';

-- 3. old backup tables
drop table if exists public._p3_backup_column_grants, public._p3_backup_functions, public._p3_backup_grants,
  public._p3_backup_policies, public._p3_backup_rls, public._p4_backup_policies, public._p4_backup_rls,
  public._uid_fix_map;

commit;
