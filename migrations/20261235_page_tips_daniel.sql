-- Tips inside chapter pages for Daniel Alaka (Sweethearts), per Triumph 2026-12-20:
-- in-page tipping is only for our most prolific and active creators.
-- Undo: delete from public.page_tip_writers where user_id = '967b538a-932f-44b3-b49d-e353317a33fd';
insert into public.page_tip_writers (user_id)
values ('967b538a-932f-44b3-b49d-e353317a33fd')
on conflict do nothing;

select u.name, p.user_id
from public.page_tip_writers p
join public.users u on u.id = p.user_id;
