-- Запускається один раз після деплою (секрети НЕ в репозиторії: їх кладе у Vault команда налаштування).
--   select vault.create_secret('https://<ref>.supabase.co', 'project_url');
--   select vault.create_secret('<випадковий рядок>', 'cron_secret');
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule(jobname) from cron.job where jobname = 'timetable-sync';

-- Щодня о 05:10 і 17:10 UTC (07/08 та 19/20 за Києвом).
select cron.schedule('timetable-sync', '10 5,17 * * *', $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/timetable-sync',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
    ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
$$);
