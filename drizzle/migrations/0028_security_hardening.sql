-- Reforço de segurança antes de expor o MLI AI Admin (achados do linter do Supabase).
-- 1) Nenhuma função SECURITY DEFINER do schema public pode ser chamada sem login (papel anon).
--    As funções já recusam quem não tem auth.uid(), mas isto fecha a porta de vez. Usuários logados
--    e o servidor (service_role) mantêm o acesso que já tinham; gatilhos não dependem de EXECUTE.
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef AND p.prokind = 'f'
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM anon, PUBLIC', f.sig);
    -- Mantém quem já podia: usuários logados e o servidor.
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
END $$;

-- As funções que usuários logados chamam continuam liberadas para authenticated (o REVOKE de PUBLIC
-- acima removeria esse acesso herdado). Lista = funções chamadas pelo app + gatilhos inofensivos.
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef AND p.prokind = 'f'
       AND p.proname NOT IN (
         -- só o servidor (já eram restritas)
         'import_mercado_phone_sale','mercado_phone_claim','mercado_phone_import_claim',
         'wa_apply_statuses','wa_conversation_for','wa_link_client','wa_process_event','wa_replay_events','wa_store_message',
         'credit_contract_of_device','crm_followup_on_proposal')
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
  END LOOP;
END $$;

-- 2) search_path fixo nas funções que não tinham.
ALTER FUNCTION public.wa_phone_key(text) SET search_path = public;
ALTER FUNCTION public.safe_uuid(text) SET search_path = public;
ALTER FUNCTION public.crm_next_business_day(date) SET search_path = public;
