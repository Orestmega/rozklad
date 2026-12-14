-- Нагадування щохвилини (секрети вже у Vault: project_url, cron_secret).
select cron.unschedule(jobname) from cron.job where jobname = 'remind';
select cron.schedule('remind', '* * * * *', $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/remind',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
$$);
