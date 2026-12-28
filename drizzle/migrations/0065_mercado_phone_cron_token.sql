-- Tarefa agendada do Mercado Phone autenticada (rigor 11: rota não fica pública só porque um agendador a chama).
-- O token é gerado aqui, dentro do banco, e guardado no Vault: nunca passa por chat, Git, logs ou variável de ambiente.
-- O pg_cron lê o token do Vault na hora de cada chamada e o envia no cabeçalho `x-cron-token`; a Edge Function
-- `mercado-phone-sync` só trabalha quando `mercado_phone_cron_token_ok(token)` (service_role) confirma.

-- 1. Token no Vault (idempotente: não troca um token que já existe).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'mercado_phone_sync_cron_token') THEN
    PERFORM vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'mercado_phone_sync_cron_token',
      'Autentica o pg_cron na Edge Function mercado-phone-sync (0065).'
    );
  END IF;
END $$;

-- 2. Conferência do token, só para service_role (a Edge Function). Compara os hashes, nunca devolve o token.
CREATE OR REPLACE FUNCTION public.mercado_phone_cron_token_ok(_token text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(length(_token), 0) >= 32 AND EXISTS (
    SELECT 1 FROM vault.decrypted_secrets s
    WHERE s.name = 'mercado_phone_sync_cron_token'
      AND extensions.digest(s.decrypted_secret, 'sha256') = extensions.digest(_token, 'sha256')
  );
$$;
REVOKE ALL ON FUNCTION public.mercado_phone_cron_token_ok(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mercado_phone_cron_token_ok(text) TO service_role;

-- 3. Agendamento: mesma frequência e mesmo endereço da 0052, agora com o token lido do Vault em cada execução.
SELECT cron.unschedule('mercado-phone-sync') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mercado-phone-sync');
SELECT cron.schedule(
  'mercado-phone-sync',
  '*/3 * * * *',
  $cron$
  SELECT net.http_post(
    url := 'https://wcciiybzpaajrxilgiuj.supabase.co/functions/v1/mercado-phone-sync',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-token', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'mercado_phone_sync_cron_token')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
  $cron$
);
