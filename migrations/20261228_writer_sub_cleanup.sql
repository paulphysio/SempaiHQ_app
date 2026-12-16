-- Remove the leftover test subscription (tx 'fake_sig_12345', dummy wallet …1111,
-- writer account gone) and make writer_subscription_stats run with the
-- viewer's own permissions instead of the owner's (Security Definer warning).
delete from public.writer_subscriptions
 where id = '8982a2c5-5e66-4456-bc14-0ca614743ec6'
   and transaction_id = 'fake_sig_12345';

alter view public.writer_subscription_stats set (security_invoker = true);
