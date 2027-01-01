-- A plan item without a recipe means nothing was cooked that day; history() ignores it.
alter table public.plan_items
  alter column recipe_slug drop not null,
  alter column recipe_title drop not null;
