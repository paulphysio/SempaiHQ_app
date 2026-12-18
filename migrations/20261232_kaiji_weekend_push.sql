-- Kaiji Tourney reminders: Friday, Saturday, Sunday at 09:00 and 20:00 WAT (08:00 / 19:00 UTC).
-- push-events (kaiji_weekend) checks the day itself and never sends the same slot twice.
select cron.schedule('kaiji-weekend-morning', '0 8 * * 5,6,0', $$
  select net.http_post(
    url := (select url from public.push_config where id = 1),
    body := jsonb_build_object('table', 'kaiji_weekend', 'op', 'CRON', 'record', jsonb_build_object('slot', 'morning')),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', (select secret from public.push_config where id = 1)),
    timeout_milliseconds := 30000)
$$);
select cron.schedule('kaiji-weekend-night', '0 19 * * 5,6,0', $$
  select net.http_post(
    url := (select url from public.push_config where id = 1),
    body := jsonb_build_object('table', 'kaiji_weekend', 'op', 'CRON', 'record', jsonb_build_object('slot', 'night')),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', (select secret from public.push_config where id = 1)),
    timeout_milliseconds := 30000)
$$);
