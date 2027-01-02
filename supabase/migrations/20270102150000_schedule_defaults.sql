-- A new installation starts with a main dish every day and the email three days before the first meal of the week.
-- A household that already uses the app keeps its days and its fixed day of the email.
alter table public.settings
  alter column cook_days set default '{mon,tue,wed,thu,fri,sat,sun}',
  -- Days between the email and the first meal it plans; null = the email goes out on send_day.
  add column send_days_before int default 3 check (send_days_before between 1 and 7);

update public.settings
set send_days_before = null
where not (
  recipients = '{}'
  and not exists (select 1 from public.plans)
  and meals is null
  and cook_days @> '{thu,sat}' and cook_days <@ '{thu,sat}'
  and send_day = 'tue' and send_hour = 18 and send_minute = 0
);

update public.settings
set cook_days = '{mon,tue,wed,thu,fri,sat,sun}'
where send_days_before is not null;
