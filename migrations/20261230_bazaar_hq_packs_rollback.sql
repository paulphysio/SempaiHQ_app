drop policy "bazaar_books: author uploads" on public.bazaar_books;
create policy "bazaar_books: author uploads" on public.bazaar_books
  for insert to authenticated
  with check (
    author_id in (select my_account_ids())
    and price_usd = any (array[1::numeric, 3::numeric])
    and max_copies = case when price_usd = 3::numeric then 50 else 100 end
    and author_share_pct = 70
    and lend_price_smp = 12500::numeric
  );
alter table public.bazaar_books drop column if exists collection;
