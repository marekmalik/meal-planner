-- Send time with minute precision (e.g. 18:30); the pg_cron tick runs every 5 minutes.
alter table public.settings
  add column send_minute int not null default 0 check (send_minute between 0 and 59);
