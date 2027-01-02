-- A household can get its plan a few meals at a time, so one week can have several plans, each with its own email.
alter table public.settings
  -- Meals in one email; null = one email for the whole week.
  add column meals_per_email int check (meals_per_email between 1 and 28);

alter table public.plans
  -- 0 = the whole week; 1-7 = a part of the week, by the weekday of its first meal (1 = Monday).
  add column part int not null default 0 check (part between 0 and 7),
  drop constraint plans_week_start_key,
  add constraint plans_week_start_part_key unique (week_start, part);

-- As before, for one part of the week. Without p_part it claims the whole week, as the previous version of the app does.
drop function public.claim_plan(date);
create function public.claim_plan(p_week_start date, p_part int default 0)
returns table(plan jsonb, claimed boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row public.plans;
begin
  insert into public.plans (week_start, part, status)
  values (p_week_start, p_part, 'sending')
  on conflict (week_start, part) do nothing
  returning * into v_row;

  if found then
    return query select to_jsonb(v_row), true;
    return;
  end if;

  select * into v_row from public.plans where week_start = p_week_start and part = p_part for update;

  if v_row.status = 'failed'
     or (v_row.status = 'sending' and v_row.updated_at < now() - interval '15 minutes') then
    delete from public.plan_items where plan_id = v_row.id;
    update public.plans
      set status = 'sending', updated_at = now(), email_message_id = null
      where id = v_row.id
      returning * into v_row;
    return query select to_jsonb(v_row), true;
    return;
  end if;

  return query select to_jsonb(v_row), false;
end;
$$;

revoke execute on function public.claim_plan(date, int) from public, anon, authenticated;
grant execute on function public.claim_plan(date, int) to service_role;
