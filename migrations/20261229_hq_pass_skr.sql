-- HQ Access Pass: accept SKR (the app now offers USDC, SOL, SKR; SMP stays
-- accepted so payments from older app versions still activate a pass).
alter table public.hq_passes drop constraint hq_passes_currency_check;
alter table public.hq_passes add constraint hq_passes_currency_check
  check (currency in ('SOL', 'USDC', 'SMP', 'SKR'));
