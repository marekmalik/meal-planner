-- Meal preferences: allowed proteins for the rotation, novinka frequency, and the queue of requested recipe slugs.
alter table public.settings
  add column allowed_bilkovina text[] not null
    default '{kure,hovezi,veprove,ryba,morske-plody,kruta,kachna,husa,kralik}',
  add column novinky text not null default 'sometimes' check (novinky in ('none','sometimes','often')),
  add column next_meals text[] not null default '{}';
