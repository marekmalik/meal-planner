-- The email offers what is left at home after cooking for the pantry list, so the app remembers what it put in the cart.
create table public.bought_items (
  query text primary key,
  product_id bigint not null,
  product_name text not null,
  bought_at timestamptz not null default now(),
  -- The AI's verdict: most of the pack stays at home and keeps for months; null = not judged yet.
  keeps boolean,
  -- Emails that offered the ingredient since it was last bought.
  offers int not null default 0 check (offers >= 0),
  -- Added to the pantry list from an email since it was last bought.
  in_pantry_at timestamptz
);

alter table public.bought_items enable row level security;
revoke all on table public.bought_items from anon, authenticated;
grant all on table public.bought_items to service_role;

-- Start with what was bought before: the remembered choices and the products Claude added in a chat.
insert into public.bought_items (query, product_id, product_name, bought_at)
select query, product_id, product_name, updated_at from public.product_prefs;

insert into public.bought_items (query, product_id, product_name, bought_at)
select distinct on (item->>'query') item->>'query', (item->>'productId')::bigint, item->>'productName', a.at
from public.audit_log a
cross join lateral jsonb_array_elements(
  case when jsonb_typeof(a.params->'items') = 'array' then a.params->'items' else '[]'::jsonb end
) as item
where a.tool = 'add_products' and a.ok
  and item->>'query' <> '' and item->>'productName' <> '' and item->>'productId' ~ '^[0-9]{1,18}$'
order by item->>'query', a.at desc
on conflict (query) do update
  set product_id = excluded.product_id, product_name = excluded.product_name, bought_at = excluded.bought_at
  where excluded.bought_at > bought_items.bought_at;

-- The link to the page that adds to the pantry list.
alter table public.actions
  drop constraint actions_kind_check,
  add constraint actions_kind_check check (kind in ('cart','reroll','pantry'));
