-- Any number of meals a week from any category. Only adds columns with defaults, so the previous version of the app keeps working.

alter table public.settings
  -- [{"day":"thu","category":"hlavni-jidlo"}, ...]; null = one main dish on each of cook_days.
  add column meals jsonb check (meals is null or jsonb_typeof(meals) = 'array'),
  -- Days on which a recipe with stav novinka may be planned.
  add column novinky_days text[] not null default '{sat,sun}',
  -- Dishes that take longer are avoided from Monday to Friday; null = no limit.
  add column weekday_max_minutes int default 45 check (weekday_max_minutes between 5 and 600),
  -- Free text passed to the AI that picks the most varied week.
  add column household_note text not null default '' check (char_length(household_note) <= 500);

alter table public.plan_items
  -- Category of the planned meal, not of the recipe: a requested recipe may come from another one.
  add column category text not null default 'hlavni-jidlo',
  -- Order of the meal within its day, from 1.
  add column slot int not null default 1 check (slot between 1 and 4);

-- As before; a replacement keeps the category and the slot of the item it replaces unless p_new says otherwise.
create or replace function public.replace_plan_item(p_old uuid, p_new jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_old public.plan_items;
  v_new public.plan_items;
begin
  select * into v_old from public.plan_items where id = p_old;

  insert into public.plan_items (plan_id, day, date, recipe_slug, recipe_title, bilkovina, omacka, stav, category, slot)
  values (
    (p_new->>'plan_id')::uuid,
    p_new->>'day',
    (p_new->>'date')::date,
    p_new->>'recipe_slug',
    p_new->>'recipe_title',
    p_new->>'bilkovina',
    p_new->>'omacka',
    p_new->>'stav',
    coalesce(p_new->>'category', v_old.category, 'hlavni-jidlo'),
    coalesce((p_new->>'slot')::int, v_old.slot, 1)
  )
  returning * into v_new;

  update public.plan_items set replaced_by = v_new.id
    where id = p_old and replaced_by is null;

  if not found then
    raise exception 'already_replaced';
  end if;

  return to_jsonb(v_new);
end;
$$;
