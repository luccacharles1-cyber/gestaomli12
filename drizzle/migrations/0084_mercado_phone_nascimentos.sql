-- Data de nascimento dos clientes vinda do Mercado Phone (Vendas → Aniversários).
-- A Edge Function `mercado-phone-birthdays` só lê o Mercado Phone e só preenche `clients.birth_date` vazio.
-- Mesmo token do Vault da 0065. Publique a função antes de aplicar. Repetir esta migração não duplica as tarefas:
-- `cron.schedule` com o mesmo nome substitui a existente.

-- 1. De hora em hora: clientes cadastrados nos últimos 3 dias.
SELECT cron.schedule(
  'mercado-phone-birthdays-recentes',
  '7 * * * *',
  $cron$
  SELECT net.http_post(
    url := 'https://wcciiybzpaajrxilgiuj.supabase.co/functions/v1/mercado-phone-birthdays',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-token', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'mercado_phone_sync_cron_token')
    ),
    body := '{"apply":true,"recent_days":3}'::jsonb,
    timeout_milliseconds := 145000
  )
  $cron$
);

-- 2. Todo dia às 4h10 de Brasília (7h10 UTC): todos os clientes sem data.
SELECT cron.schedule(
  'mercado-phone-birthdays-todos',
  '10 7 * * *',
  $cron$
  SELECT net.http_post(
    url := 'https://wcciiybzpaajrxilgiuj.supabase.co/functions/v1/mercado-phone-birthdays',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-token', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'mercado_phone_sync_cron_token')
    ),
    body := '{"apply":true}'::jsonb,
    timeout_milliseconds := 145000
  )
  $cron$
);
