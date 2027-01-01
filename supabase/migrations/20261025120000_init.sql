-- Initial schema for the meal planner.
-- Every table has RLS enabled with no policies: only service_role (which bypasses RLS) may access data.

-- settings: a single row (id = 1)
create table public.settings (
  id int primary key default 1 check (id = 1),
  send_day text not null default 'tue' check (send_day in ('mon','tue','wed','thu','fri','sat','sun')),
  send_hour int not null default 18 check (send_hour between 0 and 23),
  cook_days text[] not null default '{thu,sat}',
  cooldown_days int not null default 14 check (cooldown_days between 0 and 60),
  recipients text[] not null default '{}',
  paused_until date,
  last_alert_at timestamptz
);
insert into public.settings default values;

create table public.plans (
  id uuid primary key default gen_random_uuid(),
  week_start date not null unique,
  status text not null check (status in ('sending','sent','failed','skipped')),
  email_message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.plan_items (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.plans(id) on delete cascade,
  day text not null,
  date date not null,
  recipe_slug text not null,
  recipe_title text not null,
  bilkovina text,
  omacka text,
  stav text,
  replaced_by uuid references public.plan_items(id),
  created_at timestamptz not null default now()
);
create index plan_items_plan_id_idx on public.plan_items (plan_id);
create index plan_items_date_idx on public.plan_items (date);

create table public.actions (
  nonce text primary key,
  kind text not null check (kind in ('cart','reroll')),
  plan_id uuid not null references public.plans(id) on delete cascade,
  target text not null,
  created_at timestamptz not null default now(),
  used_at timestamptz,
  result jsonb
);

create table public.product_prefs (
  query text primary key,
  product_id bigint not null,
  product_name text not null,
  updated_at timestamptz not null default now()
);

create table public.heartbeat (
  source text primary key,
  at timestamptz not null default now()
);

create table public.secrets_kv (
  name text primary key,
  ciphertext text not null,
  version int not null,
  updated_at timestamptz not null default now()
);

create table public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor text not null,
  tool text not null,
  params jsonb,
  ok boolean not null,
  result jsonb
);

-- RLS and grants
alter table public.settings enable row level security;
alter table public.plans enable row level security;
alter table public.plan_items enable row level security;
alter table public.actions enable row level security;
alter table public.product_prefs enable row level security;
alter table public.heartbeat enable row level security;
alter table public.secrets_kv enable row level security;
alter table public.audit_log enable row level security;

revoke all on table
  public.settings, public.plans, public.plan_items, public.actions,
  public.product_prefs, public.heartbeat, public.secrets_kv, public.audit_log
  from anon, authenticated;
grant all on table
  public.settings, public.plans, public.plan_items, public.actions,
  public.product_prefs, public.heartbeat, public.secrets_kv, public.audit_log
  to service_role;

revoke all on sequence public.audit_log_id_seq from anon, authenticated;
grant all on sequence public.audit_log_id_seq to service_role;

-- Claims the week's plan for sending; takes over a failed plan or a stale 'sending' one.
create function public.claim_plan(p_week_start date)
returns table(plan jsonb, claimed boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row public.plans;
begin
  insert into public.plans (week_start, status)
  values (p_week_start, 'sending')
  on conflict (week_start) do nothing
  returning * into v_row;

  if found then
    return query select to_jsonb(v_row), true;
    return;
  end if;

  select * into v_row from public.plans where week_start = p_week_start for update;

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

-- Inserts the replacement item and marks the old one; fails when the old one is already replaced.
create function public.replace_plan_item(p_old uuid, p_new jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_new public.plan_items;
begin
  insert into public.plan_items (plan_id, day, date, recipe_slug, recipe_title, bilkovina, omacka, stav)
  values (
    (p_new->>'plan_id')::uuid,
    p_new->>'day',
    (p_new->>'date')::date,
    p_new->>'recipe_slug',
    p_new->>'recipe_title',
    p_new->>'bilkovina',
    p_new->>'omacka',
    p_new->>'stav'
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

revoke execute on function public.claim_plan(date) from public, anon, authenticated;
grant execute on function public.claim_plan(date) to service_role;
revoke execute on function public.replace_plan_item(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.replace_plan_item(uuid, jsonb) to service_role;
