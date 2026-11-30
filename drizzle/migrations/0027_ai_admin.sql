-- MLI AI ADMIN 1.0 — Fase 2: base segura do agente (modo supervisionado).
-- Regras:
--  - Tudo é por loja (store_id) e protegido por RLS; o agente roda no servidor com o cliente Supabase
--    DO USUÁRIO, então cada leitura herda as permissões dele (custos, financeiro, conversas...).
--  - O agente nunca executa alterações: ele só cria pedidos (ai_change_requests) que uma pessoa aprova.
--    A execução (fase 5) usa as RPCs/rotas já existentes com o cliente de quem aprovou.
--  - Nova permissão por membro: can_use_ai (proprietário sempre pode).

ALTER TABLE public.store_members ADD COLUMN IF NOT EXISTS can_use_ai boolean NOT NULL DEFAULT false;

-- has_store_permission ganha 'use_ai' (demais permissões inalteradas).
CREATE OR REPLACE FUNCTION public.has_store_permission(_store_id uuid, _perm text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.store_access_ok(_store_id) AND EXISTS (
    SELECT 1 FROM public.store_members m
    WHERE m.store_id = _store_id AND m.user_id = auth.uid()
      AND (m.role = 'owner' OR CASE _perm
        WHEN 'view_costs' THEN m.can_view_costs
        WHEN 'view_finance' THEN m.can_view_finance
        WHEN 'give_discounts' THEN m.can_give_discounts
        WHEN 'approve_evaluations' THEN m.can_approve_evaluations
        WHEN 'manage_inventory' THEN m.can_manage_inventory
        WHEN 'manage_team' THEN m.can_manage_team
        WHEN 'register_sales' THEN m.can_register_sales
        WHEN 'cancel_sales' THEN m.can_cancel_sales
        WHEN 'register_payments' THEN m.can_register_payments
        WHEN 'reverse_payments' THEN m.can_reverse_payments
        WHEN 'approve_credit' THEN m.can_approve_credit
        WHEN 'renegotiate' THEN m.can_renegotiate
        WHEN 'view_contracts' THEN m.can_view_contracts
        WHEN 'attend_chats' THEN m.can_attend_chats
        WHEN 'use_ai' THEN m.can_use_ai
        ELSE false END)
  )
$$;

-- Configuração por loja: desligado por padrão; limite diário de tokens.
CREATE TABLE public.ai_settings (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  daily_token_limit integer NOT NULL DEFAULT 200000 CHECK (daily_token_limit >= 0),
  updated_by uuid DEFAULT auth.uid(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.ai_settings TO authenticated;
GRANT ALL ON public.ai_settings TO service_role;
ALTER TABLE public.ai_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ai members read settings" ON public.ai_settings FOR SELECT TO authenticated
  USING (public.has_store_permission(store_id, 'use_ai'));
CREATE POLICY "owner insert ai settings" ON public.ai_settings FOR INSERT TO authenticated
  WITH CHECK (public.is_store_owner(store_id));
CREATE POLICY "owner update ai settings" ON public.ai_settings FOR UPDATE TO authenticated
  USING (public.is_store_owner(store_id)) WITH CHECK (public.is_store_owner(store_id));

-- Conversas: cada usuário vê as próprias; o proprietário vê todas da loja (auditoria).
CREATE TABLE public.ai_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  user_id uuid NOT NULL DEFAULT auth.uid(),
  title text,
  -- 'idle' = aguardando o usuário; 'running' = laço em andamento (retomável em etapas)
  state text NOT NULL DEFAULT 'idle' CHECK (state IN ('idle','running','error')),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_conversations_user ON public.ai_conversations (store_id, user_id, updated_at DESC);
GRANT SELECT, INSERT, UPDATE ON public.ai_conversations TO authenticated;
GRANT ALL ON public.ai_conversations TO service_role;
ALTER TABLE public.ai_conversations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ai read own or owner" ON public.ai_conversations FOR SELECT TO authenticated
  USING (public.has_store_permission(store_id, 'use_ai') AND (user_id = auth.uid() OR public.is_store_owner(store_id)));
CREATE POLICY "ai create own" ON public.ai_conversations FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.has_store_permission(store_id, 'use_ai'));
CREATE POLICY "ai update own" ON public.ai_conversations FOR UPDATE TO authenticated
  USING (user_id = auth.uid() AND public.has_store_permission(store_id, 'use_ai'))
  WITH CHECK (user_id = auth.uid() AND public.has_store_permission(store_id, 'use_ai'));

-- Mensagens: blocos da API guardados como vieram (append-only; necessário para thinking/fallback).
CREATE TABLE public.ai_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES public.ai_conversations(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant')),
  content jsonb NOT NULL,
  usage jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_messages_conv ON public.ai_messages (conversation_id, id);
GRANT SELECT, INSERT ON public.ai_messages TO authenticated;
GRANT ALL ON public.ai_messages TO service_role;
ALTER TABLE public.ai_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ai read messages of visible conversations" ON public.ai_messages FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.ai_conversations c WHERE c.id = conversation_id AND c.store_id = ai_messages.store_id
    AND public.has_store_permission(c.store_id, 'use_ai') AND (c.user_id = auth.uid() OR public.is_store_owner(c.store_id))));
CREATE POLICY "ai append to own conversation" ON public.ai_messages FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.ai_conversations c WHERE c.id = conversation_id AND c.store_id = ai_messages.store_id
    AND c.user_id = auth.uid() AND public.has_store_permission(c.store_id, 'use_ai')));

-- Pedidos de alteração preparados pelo agente: só RPCs gravam; ninguém executa sem aprovação.
CREATE TABLE public.ai_change_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES public.ai_conversations(id) ON DELETE SET NULL,
  requested_by uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('crm.task.create','crm.task.reschedule','crm.task.complete','crm.opportunity.stage','whatsapp.message.send','other')),
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary text NOT NULL CHECK (length(summary) BETWEEN 3 AND 1000),
  status text NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','aprovada','rejeitada','executada','erro','expirada')),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text,
  result jsonb,
  error text,
  client_token uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'pendente' OR decided_by IS NOT NULL OR status = 'expirada')
);
CREATE INDEX ai_change_requests_store ON public.ai_change_requests (store_id, status, created_at DESC);
GRANT SELECT ON public.ai_change_requests TO authenticated;
GRANT ALL ON public.ai_change_requests TO service_role;
ALTER TABLE public.ai_change_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ai read requests" ON public.ai_change_requests FOR SELECT TO authenticated
  USING (public.has_store_permission(store_id, 'use_ai')
    AND (requested_by = auth.uid() OR public.is_store_owner(store_id) OR public.has_store_permission(store_id, 'manage_team')));

-- Auditoria do agente (somente inserção via função; leitura pelo proprietário).
CREATE TABLE public.ai_audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  actor uuid,
  conversation_id uuid,
  event text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_audit_log_store ON public.ai_audit_log (store_id, created_at DESC);
GRANT SELECT ON public.ai_audit_log TO authenticated;
GRANT ALL ON public.ai_audit_log TO service_role;
ALTER TABLE public.ai_audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "owner reads ai audit" ON public.ai_audit_log FOR SELECT TO authenticated
  USING (public.is_store_owner(store_id));

-- Uso diário de tokens por loja (limite em ai_settings.daily_token_limit).
CREATE TABLE public.ai_usage_daily (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  day date NOT NULL,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  requests integer NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, day)
);
GRANT SELECT ON public.ai_usage_daily TO authenticated;
GRANT ALL ON public.ai_usage_daily TO service_role;
ALTER TABLE public.ai_usage_daily ENABLE ROW LEVEL SECURITY;
CREATE POLICY "owner reads ai usage" ON public.ai_usage_daily FOR SELECT TO authenticated
  USING (public.is_store_owner(store_id));

-- ---------------------------------------------------------------------------------------------
-- Funções (security definer, checam permissão com auth.uid()).

/** Registra um evento de auditoria do agente na loja do usuário. */
CREATE OR REPLACE FUNCTION public.ai_log(_store_id uuid, _conversation_id uuid, _event text, _detail jsonb DEFAULT '{}'::jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF NOT has_store_permission(_store_id, 'use_ai') THEN RAISE EXCEPTION 'Sem permissão para usar o MLI AI Admin.'; END IF;
  IF length(coalesce(_event, '')) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'Evento inválido.'; END IF;
  INSERT INTO ai_audit_log (store_id, actor, conversation_id, event, detail) VALUES (_store_id, auth.uid(), _conversation_id, _event, coalesce(_detail, '{}'::jsonb));
END $$;

/**
 * Reserva orçamento de tokens antes de uma chamada ao modelo e registra o consumo depois.
 * Devolve false (sem registrar) se o agente estiver desligado ou o limite diário já tiver sido atingido.
 */
CREATE OR REPLACE FUNCTION public.ai_track_usage(_store_id uuid, _input bigint, _output bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s ai_settings%ROWTYPE; used bigint; d date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF NOT has_store_permission(_store_id, 'use_ai') THEN RAISE EXCEPTION 'Sem permissão para usar o MLI AI Admin.'; END IF;
  IF _input < 0 OR _output < 0 THEN RAISE EXCEPTION 'Uso inválido.'; END IF;
  SELECT * INTO s FROM ai_settings WHERE store_id = _store_id;
  IF NOT FOUND OR NOT s.enabled THEN RETURN false; END IF;
  SELECT coalesce(input_tokens + output_tokens, 0) INTO used FROM ai_usage_daily WHERE store_id = _store_id AND day = d FOR UPDATE;
  IF coalesce(used, 0) >= s.daily_token_limit AND (_input + _output) = 0 THEN RETURN false; END IF;
  INSERT INTO ai_usage_daily (store_id, day, input_tokens, output_tokens, requests)
    VALUES (_store_id, d, _input, _output, CASE WHEN _input + _output > 0 THEN 1 ELSE 0 END)
    ON CONFLICT (store_id, day) DO UPDATE SET input_tokens = ai_usage_daily.input_tokens + _input,
      output_tokens = ai_usage_daily.output_tokens + _output,
      requests = ai_usage_daily.requests + CASE WHEN _input + _output > 0 THEN 1 ELSE 0 END;
  RETURN true;
END $$;

/** O agente prepara um pedido de alteração (nunca executa). */
CREATE OR REPLACE FUNCTION public.ai_request_create(_store_id uuid, _conversation_id uuid, _action text, _params jsonb, _summary text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF NOT has_store_permission(_store_id, 'use_ai') THEN RAISE EXCEPTION 'Sem permissão para usar o MLI AI Admin.'; END IF;
  IF _conversation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ai_conversations WHERE id = _conversation_id AND store_id = _store_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Conversa inválida.'; END IF;
  IF pg_column_size(coalesce(_params, '{}'::jsonb)) > 16384 THEN RAISE EXCEPTION 'Parâmetros grandes demais.'; END IF;
  INSERT INTO ai_change_requests (store_id, conversation_id, requested_by, action, params, summary)
    VALUES (_store_id, _conversation_id, auth.uid(), _action, coalesce(_params, '{}'::jsonb), trim(_summary))
    RETURNING id INTO r;
  INSERT INTO ai_audit_log (store_id, actor, conversation_id, event, detail)
    VALUES (_store_id, auth.uid(), _conversation_id, 'request.created', jsonb_build_object('request_id', r, 'action', _action));
  RETURN r;
END $$;

/**
 * Aprovação ou rejeição humana. Nesta fase: proprietário ou quem gerencia a equipe.
 * Quem pediu não aprova o próprio pedido (exceto o proprietário, dono da loja).
 */
CREATE OR REPLACE FUNCTION public.ai_request_decide(_id uuid, _approve boolean, _note text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE q ai_change_requests%ROWTYPE; st text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT * INTO q FROM ai_change_requests WHERE id = _id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido não encontrado.'; END IF;
  IF NOT (is_store_owner(q.store_id) OR has_store_permission(q.store_id, 'manage_team')) THEN RAISE EXCEPTION 'Sem permissão para aprovar pedidos do agente.'; END IF;
  IF q.requested_by = auth.uid() AND NOT is_store_owner(q.store_id) THEN RAISE EXCEPTION 'Quem pediu não pode aprovar o próprio pedido.'; END IF;
  IF q.status <> 'pendente' THEN RETURN q.status; END IF;                       -- idempotente
  IF q.expires_at < now() THEN
    UPDATE ai_change_requests SET status = 'expirada', updated_at = now() WHERE id = _id; RETURN 'expirada'; END IF;
  st := CASE WHEN _approve THEN 'aprovada' ELSE 'rejeitada' END;
  UPDATE ai_change_requests SET status = st, decided_by = auth.uid(), decided_at = now(), decision_note = nullif(trim(_note), ''), updated_at = now() WHERE id = _id;
  INSERT INTO ai_audit_log (store_id, actor, conversation_id, event, detail)
    VALUES (q.store_id, auth.uid(), q.conversation_id, 'request.' || st, jsonb_build_object('request_id', _id, 'action', q.action));
  RETURN st;
END $$;

/** Resultado da execução (fase 5): só quem aprovou registra, uma única vez. */
CREATE OR REPLACE FUNCTION public.ai_request_finish(_id uuid, _ok boolean, _result jsonb, _error text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE q ai_change_requests%ROWTYPE; st text := CASE WHEN _ok THEN 'executada' ELSE 'erro' END;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT * INTO q FROM ai_change_requests WHERE id = _id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido não encontrado.'; END IF;
  IF q.decided_by IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Só quem aprovou registra a execução.'; END IF;
  IF q.status IN ('executada','erro') THEN RETURN q.status; END IF;
  IF q.status <> 'aprovada' THEN RAISE EXCEPTION 'Pedido não está aprovado.'; END IF;
  UPDATE ai_change_requests SET status = st, result = _result, error = left(_error, 1000), updated_at = now() WHERE id = _id;
  INSERT INTO ai_audit_log (store_id, actor, conversation_id, event, detail)
    VALUES (q.store_id, auth.uid(), q.conversation_id, 'request.' || st, jsonb_build_object('request_id', _id, 'action', q.action));
  RETURN st;
END $$;

REVOKE ALL ON FUNCTION public.ai_log(uuid, uuid, text, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ai_track_usage(uuid, bigint, bigint) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ai_request_create(uuid, uuid, text, jsonb, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ai_request_decide(uuid, boolean, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ai_request_finish(uuid, boolean, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ai_log(uuid, uuid, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ai_track_usage(uuid, bigint, bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ai_request_create(uuid, uuid, text, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ai_request_decide(uuid, boolean, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ai_request_finish(uuid, boolean, jsonb, text) TO authenticated;
