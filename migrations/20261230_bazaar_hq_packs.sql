-- Sempai HQ packs in the Bazaar (first: "Sempai HQ Public Domain").
-- A book's pack is set by admins only; authors can't put their own uploads in one.
alter table public.bazaar_books add column if not exists collection text;

drop policy "bazaar_books: author uploads" on public.bazaar_books;
create policy "bazaar_books: author uploads" on public.bazaar_books
  for insert to authenticated
  with check (
    author_id in (select my_account_ids())
    and price_usd = any (array[1::numeric, 3::numeric])
    and max_copies = case when price_usd = 3::numeric then 50 else 100 end
    and author_share_pct = 70
    and lend_price_smp = 12500::numeric
    and collection is null
  );

