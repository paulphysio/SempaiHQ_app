-- Move Triumph's public-domain uploads into the Sempai HQ Public Domain pack.
-- Owner becomes the treasury account (so the server keeps them lend-only), sale off, lending on at 2.5M SMP.
update public.bazaar_books
set author_id = '3a49953d-30d7-4ec0-b4e8-4454fcd727ad',
    author_name = 'Sempai HQ',
    collection = 'Sempai HQ Public Domain',
    lend_price_smp = 2500000,
    sale_enabled = false,
    lending_enabled = true,
    updated_at = now()
where id in (
  '25f5a122-84ad-4891-abfb-c4b3b68a7776', -- Pride and Prejudice (Jane Austen)
  '81188c98-9772-462c-a686-3b0a4d896301', -- The Picture of Dorian Grey (Oscar Wilde)
  '7a506c02-ba53-498e-bbb2-4a7c2da74142', -- Wuthering Heights (Emily Bronte)
  'd1054a34-19e4-4737-af88-690abb1a8a12'  -- The Count of Monte Cristo (Alexandre Dumas)
);
