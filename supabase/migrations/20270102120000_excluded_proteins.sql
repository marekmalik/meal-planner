-- Every protein may be planned unless the household excludes it, so a protein added to the app later needs no change here.
alter table public.settings
  add column excluded_bilkovina text[] not null default '{}';

-- A list the household changed keeps its meaning: what it did not allow becomes excluded. The untouched original list
-- had only meat and fish because that was the default, so it excludes nothing. syr was split from bez-masa and follows it.
update public.settings
set excluded_bilkovina = array(
  select b
  from unnest('{kure,hovezi,veprove,ryba,morske-plody,kruta,kachna,husa,kralik,lusteniny,vejce,syr,tofu,bez-masa}'::text[])
    with ordinality as t(b, n)
  where b <> all (allowed_bilkovina)
    and not (b = 'syr' and 'bez-masa' = any (allowed_bilkovina))
  order by n
)
where not (
  allowed_bilkovina @> '{kure,hovezi,veprove,ryba,morske-plody,kruta,kachna,husa,kralik}'
  and allowed_bilkovina <@ '{kure,hovezi,veprove,ryba,morske-plody,kruta,kachna,husa,kralik}'
);

-- allowed_bilkovina stays because the previous version of the app still reads it while this one is being deployed.
comment on column public.settings.allowed_bilkovina is 'Replaced by excluded_bilkovina.';
