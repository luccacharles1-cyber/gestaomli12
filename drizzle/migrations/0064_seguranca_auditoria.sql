-- Auditoria de segurança (dezembro/2026): fecha gravações diretas que pulavam as funções oficiais e tira privilégios
-- que nenhum usuário do app precisa. Nenhum dado é alterado.
--
-- Como diferenciar "direto do navegador" de "dentro de uma função oficial": as funções oficiais são SECURITY DEFINER,
-- então dentro delas current_user é o dono da função (postgres). Uma gravação feita pela API com a sessão do usuário
-- roda como 'authenticated'. Os gatilhos abaixo só restringem esse segundo caso; RPCs, webhooks e tarefas do servidor
-- (service_role) continuam como estavam.

-- 1) TRUNCATE ignora RLS e apaga a tabela inteira; TRIGGER e REFERENCES também não são usados pelo app.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm') LOOP
    EXECUTE format('REVOKE TRUNCATE, TRIGGER, REFERENCES ON public.%I FROM anon, authenticated', t.relname);
  END LOOP;
END $$;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLES FROM anon, authenticated;

-- 2) Financeiro: pela API o usuário só cria lançamento manual / transferência e dá baixa em lançamento em aberto.
--    Recebimentos de venda, crediário, reserva, estornos e devoluções continuam só pelas funções oficiais.
CREATE OR REPLACE FUNCTION public.financial_entries_client_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE keep text[] := ARRAY['account_id', 'paid_amount', 'paid_at', 'status', 'updated_at'];
BEGIN
  IF current_user <> 'authenticated' THEN RETURN NEW; END IF;
  IF NEW.account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM financial_accounts a WHERE a.id = NEW.account_id AND a.store_id = NEW.store_id) THEN
    RAISE EXCEPTION 'Conta do Financeiro não pertence a esta loja.'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.sale_id IS NOT NULL OR NEW.contract_id IS NOT NULL OR NEW.client_id IS NOT NULL OR NEW.reversal_of IS NOT NULL
       OR NEW.reversed_by IS NOT NULL OR NEW.client_token IS NOT NULL OR NEW.is_refund OR NEW.fee <> 0 THEN
      RAISE EXCEPTION 'Recebimentos de venda, crediário, estornos e devoluções são registrados pelas telas próprias.'; END IF;
    IF NEW.category_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM financial_categories c WHERE c.id = NEW.category_id AND c.store_id = NEW.store_id) THEN
      RAISE EXCEPTION 'Categoria não pertence a esta loja.'; END IF;
    IF NEW.amount IS NULL OR NEW.amount <= 0 OR NEW.paid_amount < 0 OR NEW.paid_amount > NEW.amount THEN
      RAISE EXCEPTION 'Valor inválido.'; END IF;
    IF NEW.status IS DISTINCT FROM (CASE WHEN NEW.paid_amount >= NEW.amount THEN 'pago' WHEN NEW.paid_amount > 0 THEN 'parcial' ELSE 'pendente' END) THEN
      RAISE EXCEPTION 'Situação não confere com o valor pago.'; END IF;
    NEW.created_by := auth.uid();
    RETURN NEW;
  END IF;
  -- UPDATE: só a baixa (conta, valor pago, data e situação) de um lançamento ainda em aberto.
  IF (to_jsonb(NEW) - keep) IS DISTINCT FROM (to_jsonb(OLD) - keep) THEN
    RAISE EXCEPTION 'Pela tela só é possível dar baixa. Para corrigir um recebimento, use o estorno.'; END IF;
  IF OLD.status NOT IN ('pendente', 'parcial') OR OLD.reversed_by IS NOT NULL THEN
    RAISE EXCEPTION 'Este lançamento não está em aberto.'; END IF;
  IF NEW.paid_amount < OLD.paid_amount OR NEW.paid_amount > NEW.amount THEN RAISE EXCEPTION 'Valor da baixa inválido.'; END IF;
  IF NEW.status IS DISTINCT FROM (CASE WHEN NEW.paid_amount >= NEW.amount THEN 'pago' WHEN NEW.paid_amount > 0 THEN 'parcial' ELSE 'pendente' END) THEN
    RAISE EXCEPTION 'Situação não confere com o valor pago.'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS financial_entries_client_guard ON public.financial_entries;
CREATE TRIGGER financial_entries_client_guard BEFORE INSERT OR UPDATE ON public.financial_entries
  FOR EACH ROW EXECUTE FUNCTION public.financial_entries_client_guard();

-- 3) Equipe: pela API só mudam as permissões (can_*). Perfil, loja, e-mail, nome no Mercado Phone e desativação
--    seguem pelas funções próprias. Quem não é proprietário só concede permissões que ele mesmo tem.
CREATE OR REPLACE FUNCTION public.store_members_client_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE o jsonb := to_jsonb(OLD); n jsonb := to_jsonb(NEW); me jsonb; k text;
BEGIN
  IF current_user <> 'authenticated' THEN RETURN NEW; END IF;
  IF (SELECT jsonb_object_agg(key, value) FROM jsonb_each(n) WHERE key NOT LIKE 'can\_%')
     IS DISTINCT FROM (SELECT jsonb_object_agg(key, value) FROM jsonb_each(o) WHERE key NOT LIKE 'can\_%') THEN
    RAISE EXCEPTION 'Pela tela de equipe só as permissões podem ser alteradas.'; END IF;
  SELECT to_jsonb(m) INTO me FROM store_members m WHERE m.store_id = NEW.store_id AND m.user_id = auth.uid() AND m.deactivated_at IS NULL;
  IF me IS NULL THEN RAISE EXCEPTION 'Sem acesso a esta loja.'; END IF;
  IF me->>'role' <> 'owner' THEN
    FOR k IN SELECT key FROM jsonb_each(n) WHERE key LIKE 'can\_%' AND value = 'true'::jsonb AND o->k IS DISTINCT FROM 'true'::jsonb LOOP
      IF coalesce((me->>k)::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'Você só pode conceder permissões que você também tem.'; END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS store_members_client_guard ON public.store_members;
CREATE TRIGGER store_members_client_guard BEFORE UPDATE ON public.store_members
  FOR EACH ROW EXECUTE FUNCTION public.store_members_client_guard();

-- 4) Dados da loja: a numeração de recibos e o criador só mudam pelas funções oficiais; o logo precisa estar na pasta da loja.
CREATE OR REPLACE FUNCTION public.stores_client_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF current_user <> 'authenticated' THEN RETURN NEW; END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.receipt_seq IS DISTINCT FROM OLD.receipt_seq
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Este dado da loja não pode ser alterado pela tela.'; END IF;
  IF NEW.logo_path IS NOT NULL AND NEW.logo_path NOT LIKE NEW.id::text || '/logo/%' THEN
    RAISE EXCEPTION 'O logo precisa estar na pasta da própria loja.'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS stores_client_guard ON public.stores;
CREATE TRIGGER stores_client_guard BEFORE UPDATE ON public.stores
  FOR EACH ROW EXECUTE FUNCTION public.stores_client_guard();

-- 5) Links configurados pelo administrador só podem ser http(s): um "javascript:" rodaria no navegador das lojas.
ALTER TABLE public.mdm_settings ADD CONSTRAINT mdm_settings_support_url_http CHECK (support_url IS NULL OR support_url ~* '^https?://');
ALTER TABLE public.highlights ADD CONSTRAINT highlights_cta_url_http CHECK (cta_url IS NULL OR cta_url ~* '^https?://');
ALTER TABLE public.mdm_payments ADD CONSTRAINT mdm_payments_receipt_url_http CHECK (receipt_url IS NULL OR receipt_url ~* '^https?://');

-- 6) search_path fixo nas funções auxiliares do MDM (aviso do verificador do Supabase).
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proconfig IS NULL AND p.proname IN
             ('mdm_digits', 'mdm_cpf_valid', 'mdm_mask_cpf', 'mdm_fmt_cpf', 'mdm_txt', 'mdm_person_check', 'mdm_changed', 'mdm_person_json', 'mdm_money') LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path TO public', f);
  END LOOP;
END $$;
