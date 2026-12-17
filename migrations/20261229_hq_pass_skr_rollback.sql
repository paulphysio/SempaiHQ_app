-- Only valid while no SKR passes exist.
alter table public.hq_passes drop constraint hq_passes_currency_check;
alter table public.hq_passes add constraint hq_passes_currency_check
  check (currency in ('SOL', 'USDC', 'SMP'));
