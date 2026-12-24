-- MDM (gerenciamento de dispositivos) vendido dentro do Gestão MLI: planos por quantidade de aparelhos,
-- contratação com aceite de termos, pagamento separado da ativação técnica, aumento/redução e cancelamento
-- por solicitação, administração exclusiva do administrador da plataforma.
--
-- Regras:
--   * Planos, textos comerciais, termos e suporte são cadastrados pelo administrador (nada vem pré-preenchido:
--     sem preços ou recursos inventados).
--   * A contratação grava um retrato do plano (nome, limite, valor) — mudar o plano depois não altera contratos.
--   * Pagamento confirmado (webhook validado ou confirmação manual do administrador) leva a "aguardando_ativacao";
--     só o administrador (ou o fornecedor, quando integrado) deixa a assinatura "ativa". Nunca há ativação
--     a partir do navegador do lojista.
--   * Uma assinatura em andamento por loja (índice único parcial); ativação com trava de linha e estado exigido,
--     então chamadas repetidas não ativam duas vezes.
--   * Redução de capacidade nunca abaixo dos aparelhos vinculados; cancelamento/inadimplência nunca executam
--     nada nos aparelhos (não há comandos remotos nesta versão).
--   * Lojista: leitura da própria loja (is_store_member — o perfil Vendedor fica de fora); contratar/alterar/
--     cancelar só proprietário ou gestão de equipe (has_store_permission 'manage_team').
--   * Toda ação do administrador vai para admin_audit (autor e data).

-- ---------------------------------------------------------------------------------------------------------
-- Configuração geral (uma linha)
CREATE TABLE public.mdm_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  headline text,
  intro text,
  benefits text[] NOT NULL DEFAULT '{}',
  terms_text text,
  terms_version text,
  support_label text,
  support_url text,
  activation_guide text,
  provider_name text,
  provider_resale_confirmed boolean NOT NULL DEFAULT false,
  change_rule text NOT NULL DEFAULT 'Sem cobrança proporcional: o novo valor passa a valer a partir da próxima cobrança, depois da confirmação da equipe.',
  cancel_notice_days int NOT NULL DEFAULT 30 CHECK (cancel_notice_days BETWEEN 0 AND 365),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO public.mdm_settings (id) VALUES (1);

-- Planos (configuráveis). is_custom = "Falar com a equipe" (sem valor publicado).
CREATE TABLE public.mdm_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  device_limit int CHECK (device_limit IS NULL OR device_limit BETWEEN 1 AND 100000),
  monthly_price numeric(12,2) CHECK (monthly_price IS NULL OR monthly_price > 0),
  description text,
  benefits text[] NOT NULL DEFAULT '{}',
  is_custom boolean NOT NULL DEFAULT false,
  recommended boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT false,
  sort int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (is_custom OR (device_limit IS NOT NULL AND monthly_price IS NOT NULL))
);

-- Assinaturas (retrato do plano contratado).
CREATE TABLE public.mdm_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  plan_id uuid REFERENCES public.mdm_plans(id) ON DELETE SET NULL,
  plan_name text NOT NULL,
  device_limit int NOT NULL CHECK (device_limit > 0),
  monthly_price numeric(12,2) NOT NULL CHECK (monthly_price > 0),
  status text NOT NULL CHECK (status IN ('solicitada', 'aguardando_pagamento', 'aguardando_ativacao', 'ativa',
                                         'cancelamento_solicitado', 'cancelada', 'recusada')),
  payment_mode text NOT NULL CHECK (payment_mode IN ('manual', 'provedor')),
  payment_status text NOT NULL CHECK (payment_status IN ('a_combinar', 'pendente', 'pago', 'falhou', 'estornado')),
  payment_updated_at timestamptz,
  terms_version text NOT NULL,
  terms_accepted_at timestamptz NOT NULL,
  terms_accepted_by uuid NOT NULL,
  requested_by uuid NOT NULL,
  contact jsonb NOT NULL DEFAULT '{}'::jsonb,
  client_token text NOT NULL,
  provider_org_id text,
  provider_customer_id text,
  provider_subscription_id text,
  devices_enrolled int CHECK (devices_enrolled IS NULL OR devices_enrolled >= 0),
  devices_source text CHECK (devices_source IN ('fornecedor', 'administrador')),
  devices_synced_at timestamptz,
  next_charge_date date,
  activated_at timestamptz,
  activated_by uuid,
  cancel_requested_at timestamptz,
  cancel_effective_date date,
  canceled_at timestamptz,
  status_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, client_token)
);
CREATE UNIQUE INDEX mdm_subscriptions_one_open ON public.mdm_subscriptions (store_id)
  WHERE status NOT IN ('cancelada', 'recusada');
CREATE UNIQUE INDEX mdm_subscriptions_provider_sub ON public.mdm_subscriptions (provider_subscription_id)
  WHERE provider_subscription_id IS NOT NULL;

-- Solicitações (contratação, proposta, aumento, redução, cancelamento) e o que foi decidido.
CREATE TABLE public.mdm_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES public.mdm_subscriptions(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('contratacao', 'proposta', 'aumento', 'reducao', 'cancelamento')),
  status text NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta', 'concluida', 'recusada', 'retirada')),
  from_limit int, from_price numeric(12,2),
  to_plan_id uuid REFERENCES public.mdm_plans(id) ON DELETE SET NULL,
  to_plan_name text, to_limit int, to_price numeric(12,2),
  desired_devices int CHECK (desired_devices IS NULL OR desired_devices BETWEEN 1 AND 100000),
  message text CHECK (message IS NULL OR length(message) <= 2000),
  effective_note text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_by uuid,
  resolved_at timestamptz,
  resolution_note text
);
CREATE UNIQUE INDEX mdm_requests_one_open_change ON public.mdm_requests (subscription_id)
  WHERE status = 'aberta' AND kind IN ('aumento', 'reducao', 'cancelamento');
CREATE INDEX mdm_requests_store ON public.mdm_requests (store_id, created_at DESC);

-- Pagamentos (histórico) e eventos do provedor (idempotência / fora de ordem).
CREATE TABLE public.mdm_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL REFERENCES public.mdm_subscriptions(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('provedor', 'manual')),
  provider text,
  external_id text NOT NULL,
  amount numeric(12,2) CHECK (amount IS NULL OR amount >= 0),
  status text NOT NULL CHECK (status IN ('pendente', 'pago', 'falhou', 'estornado')),
  period_end date,
  paid_at timestamptz,
  last_event_at timestamptz NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, external_id)
);
CREATE INDEX mdm_payments_sub ON public.mdm_payments (subscription_id, created_at DESC);

CREATE TABLE public.mdm_payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  occurred_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  result text,
  UNIQUE (provider, event_id)
);

-- ---------------------------------------------------------------------------------------------------------
-- RLS: leitura por loja (membros que não são Vendedor) e pelo administrador; escrita só pelas funções.
ALTER TABLE public.mdm_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mdm_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mdm_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mdm_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mdm_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mdm_payment_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "mdm settings read" ON public.mdm_settings FOR SELECT TO authenticated USING (true);
CREATE POLICY "mdm plans read" ON public.mdm_plans FOR SELECT TO authenticated
  USING (active OR public.has_role(auth.uid(), 'admin'));
CREATE POLICY "mdm subscriptions read" ON public.mdm_subscriptions FOR SELECT TO authenticated
  USING (public.is_store_member(store_id) OR public.has_role(auth.uid(), 'admin'));
CREATE POLICY "mdm requests read" ON public.mdm_requests FOR SELECT TO authenticated
  USING (public.is_store_member(store_id) OR public.has_role(auth.uid(), 'admin'));
CREATE POLICY "mdm payments read" ON public.mdm_payments FOR SELECT TO authenticated
  USING (public.is_store_member(store_id) OR public.has_role(auth.uid(), 'admin'));
CREATE POLICY "mdm events read" ON public.mdm_payment_events FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

REVOKE ALL ON public.mdm_settings, public.mdm_plans, public.mdm_subscriptions, public.mdm_requests,
  public.mdm_payments, public.mdm_payment_events FROM anon, authenticated;
GRANT SELECT ON public.mdm_settings, public.mdm_plans, public.mdm_subscriptions, public.mdm_requests,
  public.mdm_payments, public.mdm_payment_events TO authenticated;
GRANT ALL ON public.mdm_settings, public.mdm_plans, public.mdm_subscriptions, public.mdm_requests,
  public.mdm_payments, public.mdm_payment_events TO service_role;

-- ---------------------------------------------------------------------------------------------------------
-- Auxiliares
CREATE OR REPLACE FUNCTION public.mdm_can_manage(_store_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT auth.uid() IS NOT NULL AND public.has_store_permission(_store_id, 'manage_team')
$$;

CREATE OR REPLACE FUNCTION public.mdm_open_subscription(_store_id uuid) RETURNS public.mdm_subscriptions
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT * FROM mdm_subscriptions WHERE store_id = _store_id AND status NOT IN ('cancelada', 'recusada') LIMIT 1
$$;

-- ---------------------------------------------------------------------------------------------------------
-- Lojista
-- Contratação: plano ativo e com valor; termos publicados e na versão aceita; uma assinatura em andamento por loja.
-- Sem provedor de pagamento configurado (_payment_mode = 'manual'), a solicitação fica para atendimento manual.
CREATE OR REPLACE FUNCTION public.mdm_subscribe(_store_id uuid, _plan_id uuid, _terms_version text, _contact jsonb,
                                                _client_token text, _payment_mode text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_plans; s mdm_settings; sub mdm_subscriptions; _c jsonb;
BEGIN
  IF NOT public.mdm_can_manage(_store_id) THEN
    RAISE EXCEPTION 'Só o proprietário ou quem gerencia a equipe pode contratar o MDM.'; END IF;
  IF coalesce(length(_client_token), 0) NOT BETWEEN 16 AND 100 THEN RAISE EXCEPTION 'Identificador inválido.'; END IF;
  IF _payment_mode NOT IN ('manual', 'provedor') THEN RAISE EXCEPTION 'Forma de pagamento inválida.'; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  SELECT * INTO sub FROM mdm_subscriptions WHERE store_id = _store_id AND client_token = _client_token;
  IF FOUND THEN RETURN jsonb_build_object('id', sub.id, 'status', sub.status, 'replayed', true); END IF;
  IF (public.mdm_open_subscription(_store_id)).id IS NOT NULL THEN
    RAISE EXCEPTION 'Esta loja já tem uma contratação de MDM em andamento.'; END IF;

  SELECT * INTO s FROM mdm_settings WHERE id = 1;
  IF coalesce(btrim(s.terms_text), '') = '' OR coalesce(btrim(s.terms_version), '') = '' THEN
    RAISE EXCEPTION 'Os termos do serviço ainda não foram publicados.'; END IF;
  IF _terms_version IS DISTINCT FROM s.terms_version THEN
    RAISE EXCEPTION 'Os termos foram atualizados. Leia a versão atual e aceite novamente.'; END IF;
  SELECT * INTO p FROM mdm_plans WHERE id = _plan_id;
  IF NOT FOUND OR NOT p.active THEN RAISE EXCEPTION 'Plano indisponível.'; END IF;
  IF p.is_custom THEN RAISE EXCEPTION 'Plano personalizado: solicite uma proposta.'; END IF;

  _c := jsonb_strip_nulls(jsonb_build_object(
    'responsavel', nullif(left(btrim(_contact->>'responsavel'), 120), ''),
    'razao_social', nullif(left(btrim(_contact->>'razao_social'), 160), ''),
    'documento', nullif(regexp_replace(coalesce(_contact->>'documento', ''), '\D', '', 'g'), ''),
    'email', nullif(left(btrim(_contact->>'email'), 160), ''),
    'telefone', nullif(left(btrim(_contact->>'telefone'), 40), '')));
  IF _c->>'documento' IS NOT NULL AND length(_c->>'documento') NOT IN (11, 14) THEN
    RAISE EXCEPTION 'CPF ou CNPJ inválido.'; END IF;
  IF _c->>'email' IS NULL AND _c->>'telefone' IS NULL THEN
    RAISE EXCEPTION 'Informe um e-mail ou telefone para contato.'; END IF;

  INSERT INTO mdm_subscriptions (store_id, plan_id, plan_name, device_limit, monthly_price, status, payment_mode,
    payment_status, payment_updated_at, terms_version, terms_accepted_at, terms_accepted_by, requested_by, contact, client_token)
  VALUES (_store_id, p.id, p.name, p.device_limit, p.monthly_price,
    CASE WHEN _payment_mode = 'provedor' THEN 'aguardando_pagamento' ELSE 'solicitada' END, _payment_mode,
    CASE WHEN _payment_mode = 'provedor' THEN 'pendente' ELSE 'a_combinar' END, now(),
    s.terms_version, now(), auth.uid(), auth.uid(), _c, _client_token)
  RETURNING * INTO sub;
  INSERT INTO mdm_requests (store_id, subscription_id, kind, to_plan_id, to_plan_name, to_limit, to_price, created_by)
  VALUES (_store_id, sub.id, 'contratacao', p.id, p.name, p.device_limit, p.monthly_price, auth.uid());
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (_store_id, auth.uid(), 'mdm_contratacao_solicitada', NULL, NULL,
    jsonb_build_object('subscription', sub.id, 'plano', p.name, 'limite', p.device_limit, 'valor', p.monthly_price,
                       'termos', s.terms_version, 'pagamento', _payment_mode));
  RETURN jsonb_build_object('id', sub.id, 'status', sub.status, 'replayed', false);
END $$;

-- Proposta para plano personalizado ou quando ainda não há planos publicados.
CREATE OR REPLACE FUNCTION public.mdm_request_proposal(_store_id uuid, _desired_devices int, _message text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _id uuid;
BEGIN
  IF NOT public.mdm_can_manage(_store_id) THEN
    RAISE EXCEPTION 'Só o proprietário ou quem gerencia a equipe pode solicitar proposta.'; END IF;
  IF EXISTS (SELECT 1 FROM mdm_requests WHERE store_id = _store_id AND kind = 'proposta' AND status = 'aberta') THEN
    RAISE EXCEPTION 'Já existe um pedido de proposta em aberto. A equipe vai entrar em contato.'; END IF;
  INSERT INTO mdm_requests (store_id, kind, desired_devices, message, created_by)
  VALUES (_store_id, 'proposta', _desired_devices, nullif(left(btrim(coalesce(_message, '')), 2000), ''), auth.uid())
  RETURNING id INTO _id;
  RETURN _id;
END $$;

-- Aumento ou redução: só pedido (a equipe confirma). Redução nunca abaixo dos aparelhos vinculados conhecidos.
CREATE OR REPLACE FUNCTION public.mdm_request_change(_store_id uuid, _plan_id uuid, _message text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE sub mdm_subscriptions; p mdm_plans; s mdm_settings; _kind text; _id uuid;
BEGIN
  IF NOT public.mdm_can_manage(_store_id) THEN
    RAISE EXCEPTION 'Só o proprietário ou quem gerencia a equipe pode alterar o plano.'; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  sub := public.mdm_open_subscription(_store_id);
  IF sub.id IS NULL OR sub.status <> 'ativa' THEN
    RAISE EXCEPTION 'A mudança de plano só pode ser pedida com a assinatura ativa.'; END IF;
  SELECT * INTO p FROM mdm_plans WHERE id = _plan_id;
  IF NOT FOUND OR NOT p.active OR p.is_custom THEN RAISE EXCEPTION 'Plano indisponível.'; END IF;
  IF p.device_limit = sub.device_limit THEN RAISE EXCEPTION 'Este plano tem a mesma capacidade do atual.'; END IF;
  _kind := CASE WHEN p.device_limit > sub.device_limit THEN 'aumento' ELSE 'reducao' END;
  IF _kind = 'reducao' AND sub.devices_enrolled IS NOT NULL AND sub.devices_enrolled > p.device_limit THEN
    RAISE EXCEPTION 'Há % aparelhos vinculados, acima do limite de % do novo plano. Desvincule aparelhos antes de reduzir.',
      sub.devices_enrolled, p.device_limit; END IF;
  SELECT * INTO s FROM mdm_settings WHERE id = 1;
  BEGIN
    INSERT INTO mdm_requests (store_id, subscription_id, kind, from_limit, from_price, to_plan_id, to_plan_name, to_limit,
      to_price, message, effective_note, created_by)
    VALUES (_store_id, sub.id, _kind, sub.device_limit, sub.monthly_price, p.id, p.name, p.device_limit, p.monthly_price,
      nullif(left(btrim(coalesce(_message, '')), 2000), ''), s.change_rule, auth.uid())
    RETURNING id INTO _id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Já existe uma solicitação de mudança ou cancelamento em aberto.';
  END;
  RETURN _id;
END $$;

-- Cancelamento: só pedido; informa a data prevista. Nada é executado nos aparelhos.
CREATE OR REPLACE FUNCTION public.mdm_request_cancel(_store_id uuid, _message text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE sub mdm_subscriptions; s mdm_settings; _end date; _id uuid;
BEGIN
  IF NOT public.mdm_can_manage(_store_id) THEN
    RAISE EXCEPTION 'Só o proprietário ou quem gerencia a equipe pode cancelar o MDM.'; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  sub := public.mdm_open_subscription(_store_id);
  IF sub.id IS NULL THEN RAISE EXCEPTION 'Não há assinatura de MDM para cancelar.'; END IF;
  IF sub.status = 'cancelamento_solicitado' THEN RAISE EXCEPTION 'O cancelamento já foi solicitado.'; END IF;
  SELECT * INTO s FROM mdm_settings WHERE id = 1;
  _end := CASE WHEN sub.status = 'ativa'
               THEN coalesce(sub.next_charge_date, (now() AT TIME ZONE 'America/Sao_Paulo')::date + s.cancel_notice_days)
               ELSE (now() AT TIME ZONE 'America/Sao_Paulo')::date END;
  BEGIN
    INSERT INTO mdm_requests (store_id, subscription_id, kind, from_limit, from_price, message, effective_note, created_by)
    VALUES (_store_id, sub.id, 'cancelamento', sub.device_limit, sub.monthly_price,
      nullif(left(btrim(coalesce(_message, '')), 2000), ''), 'Encerramento previsto em ' || to_char(_end, 'DD/MM/YYYY'), auth.uid())
    RETURNING id INTO _id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Já existe uma solicitação de mudança ou cancelamento em aberto.';
  END;
  UPDATE mdm_subscriptions SET status = 'cancelamento_solicitado', cancel_requested_at = now(),
    cancel_effective_date = _end, updated_at = now() WHERE id = sub.id;
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (_store_id, auth.uid(), 'mdm_cancelamento_solicitado', nullif(btrim(coalesce(_message, '')), ''),
    jsonb_build_object('status', sub.status), jsonb_build_object('status', 'cancelamento_solicitado', 'encerramento', _end));
  RETURN jsonb_build_object('request', _id, 'effective_date', _end);
END $$;

-- ---------------------------------------------------------------------------------------------------------
-- Administrador da plataforma
CREATE OR REPLACE FUNCTION public.mdm_admin_save_settings(_data jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE b mdm_settings; a mdm_settings;
BEGIN
  PERFORM public.require_platform_admin();
  SELECT * INTO b FROM mdm_settings WHERE id = 1 FOR UPDATE;
  UPDATE mdm_settings SET
    headline = nullif(btrim(coalesce(_data->>'headline', '')), ''),
    intro = nullif(btrim(coalesce(_data->>'intro', '')), ''),
    benefits = coalesce((SELECT array_agg(btrim(x)) FROM jsonb_array_elements_text(coalesce(_data->'benefits', '[]')) x
                         WHERE btrim(x) <> ''), '{}'),
    terms_text = nullif(btrim(coalesce(_data->>'terms_text', '')), ''),
    terms_version = nullif(btrim(coalesce(_data->>'terms_version', '')), ''),
    support_label = nullif(btrim(coalesce(_data->>'support_label', '')), ''),
    support_url = nullif(btrim(coalesce(_data->>'support_url', '')), ''),
    activation_guide = nullif(btrim(coalesce(_data->>'activation_guide', '')), ''),
    provider_name = nullif(btrim(coalesce(_data->>'provider_name', '')), ''),
    provider_resale_confirmed = coalesce((_data->>'provider_resale_confirmed')::boolean, false),
    change_rule = coalesce(nullif(btrim(coalesce(_data->>'change_rule', '')), ''), b.change_rule),
    cancel_notice_days = coalesce((_data->>'cancel_notice_days')::int, b.cancel_notice_days),
    updated_at = now(), updated_by = auth.uid()
  WHERE id = 1 RETURNING * INTO a;
  IF a.terms_text IS DISTINCT FROM b.terms_text AND a.terms_version IS NOT DISTINCT FROM b.terms_version AND b.terms_text IS NOT NULL THEN
    RAISE EXCEPTION 'O texto dos termos mudou: informe uma nova versão.'; END IF;
  IF a.support_url IS NOT NULL AND a.support_url !~* '^(https://|mailto:)' THEN
    RAISE EXCEPTION 'O canal de suporte precisa começar com https:// ou mailto:.'; END IF;
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (NULL, auth.uid(), 'mdm_config_alterada', NULL, to_jsonb(b) - 'updated_at', to_jsonb(a) - 'updated_at');
END $$;

CREATE OR REPLACE FUNCTION public.mdm_admin_save_plan(_id uuid, _data jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE b mdm_plans; a mdm_plans; _custom boolean := coalesce((_data->>'is_custom')::boolean, false);
BEGIN
  PERFORM public.require_platform_admin();
  IF _id IS NULL THEN
    INSERT INTO mdm_plans (name, device_limit, monthly_price, description, benefits, is_custom, recommended, active, sort)
    VALUES (btrim(_data->>'name'), nullif(_data->>'device_limit', '')::int,
      CASE WHEN _custom THEN NULL ELSE nullif(_data->>'monthly_price', '')::numeric(12,2) END,
      nullif(btrim(coalesce(_data->>'description', '')), ''),
      coalesce((SELECT array_agg(btrim(x)) FROM jsonb_array_elements_text(coalesce(_data->'benefits', '[]')) x WHERE btrim(x) <> ''), '{}'),
      _custom, coalesce((_data->>'recommended')::boolean, false), coalesce((_data->>'active')::boolean, false),
      coalesce((_data->>'sort')::int, 0))
    RETURNING * INTO a;
  ELSE
    SELECT * INTO b FROM mdm_plans WHERE id = _id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Plano não encontrado.'; END IF;
    UPDATE mdm_plans SET name = btrim(_data->>'name'), device_limit = nullif(_data->>'device_limit', '')::int,
      monthly_price = CASE WHEN _custom THEN NULL ELSE nullif(_data->>'monthly_price', '')::numeric(12,2) END,
      description = nullif(btrim(coalesce(_data->>'description', '')), ''),
      benefits = coalesce((SELECT array_agg(btrim(x)) FROM jsonb_array_elements_text(coalesce(_data->'benefits', '[]')) x WHERE btrim(x) <> ''), '{}'),
      is_custom = _custom, recommended = coalesce((_data->>'recommended')::boolean, false),
      active = coalesce((_data->>'active')::boolean, false), sort = coalesce((_data->>'sort')::int, 0), updated_at = now()
    WHERE id = _id RETURNING * INTO a;
  END IF;
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (NULL, auth.uid(), CASE WHEN _id IS NULL THEN 'mdm_plano_criado' ELSE 'mdm_plano_alterado' END, NULL,
    CASE WHEN _id IS NULL THEN NULL ELSE to_jsonb(b) END, to_jsonb(a));
  RETURN a.id;
END $$;

-- Lista para o painel do administrador (com nome da loja).
CREATE OR REPLACE FUNCTION public.mdm_admin_overview()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin();
  RETURN jsonb_build_object(
    'subscriptions', coalesce((SELECT jsonb_agg(to_jsonb(x) || jsonb_build_object('store_name', st.name) ORDER BY x.created_at DESC)
                                 FROM mdm_subscriptions x JOIN stores st ON st.id = x.store_id), '[]'::jsonb),
    'requests', coalesce((SELECT jsonb_agg(to_jsonb(r) || jsonb_build_object('store_name', st.name) ORDER BY r.created_at DESC)
                            FROM mdm_requests r JOIN stores st ON st.id = r.store_id), '[]'::jsonb),
    'payments', coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at DESC) FROM mdm_payments p), '[]'::jsonb),
    'history', coalesce((SELECT jsonb_agg(jsonb_build_object('store_id', a.store_id, 'action', a.action, 'reason', a.reason,
                                  'before', a.before, 'after', a.after, 'created_at', a.created_at,
                                  'actor', (SELECT email FROM auth.users u WHERE u.id = a.actor)) ORDER BY a.created_at DESC)
                           FROM (SELECT * FROM admin_audit WHERE action LIKE 'mdm_%' ORDER BY created_at DESC LIMIT 200) a), '[]'::jsonb));
END $$;

-- Ações do administrador sobre uma assinatura. Cada ação exige o estado certo e trava a linha.
CREATE OR REPLACE FUNCTION public.mdm_admin_action(_subscription_id uuid, _action text, _data jsonb, _reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE b mdm_subscriptions; a mdm_subscriptions; _n int; _d date;
BEGIN
  PERFORM public.require_platform_admin();
  IF coalesce(btrim(_reason), '') = '' THEN RAISE EXCEPTION 'Informe o motivo.'; END IF;
  SELECT * INTO b FROM mdm_subscriptions WHERE id = _subscription_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Assinatura não encontrada.'; END IF;

  IF _action = 'confirmar_pagamento' THEN
    -- Pagamento combinado fora do sistema e conferido pelo administrador (com referência).
    IF b.status NOT IN ('solicitada', 'aguardando_pagamento') THEN
      RAISE EXCEPTION 'O pagamento só pode ser confirmado em contratações aguardando pagamento.'; END IF;
    IF coalesce(btrim(_data->>'reference'), '') = '' THEN RAISE EXCEPTION 'Informe a referência do pagamento.'; END IF;
    INSERT INTO mdm_payments (store_id, subscription_id, source, external_id, amount, status, period_end, paid_at, last_event_at, note)
    VALUES (b.store_id, b.id, 'manual', b.id || ':' || btrim(_data->>'reference'),
      coalesce(nullif(_data->>'amount', '')::numeric(12,2), b.monthly_price), 'pago',
      nullif(_data->>'period_end', '')::date, now(), now(), _reason)
    ON CONFLICT (source, external_id) DO NOTHING;
    UPDATE mdm_subscriptions SET status = 'aguardando_ativacao', payment_status = 'pago', payment_updated_at = now(),
      next_charge_date = coalesce(nullif(_data->>'period_end', '')::date, next_charge_date), updated_at = now()
    WHERE id = b.id RETURNING * INTO a;

  ELSIF _action = 'ativar' THEN
    -- Provisionamento confirmado no fornecedor. Só a partir de "aguardando_ativacao": nunca ativa duas vezes.
    IF b.status = 'ativa' THEN RAISE EXCEPTION 'Esta assinatura já está ativa.'; END IF;
    IF b.status <> 'aguardando_ativacao' OR b.payment_status <> 'pago' THEN
      RAISE EXCEPTION 'Só é possível ativar depois do pagamento confirmado.'; END IF;
    IF coalesce(nullif(btrim(_data->>'provider_org_id'), ''), b.provider_org_id, '') = '' THEN
      RAISE EXCEPTION 'Vincule a loja à organização no fornecedor antes de ativar.'; END IF;
    UPDATE mdm_subscriptions SET status = 'ativa', activated_at = now(), activated_by = auth.uid(),
      provider_org_id = coalesce(nullif(btrim(_data->>'provider_org_id'), ''), provider_org_id), updated_at = now()
    WHERE id = b.id RETURNING * INTO a;
    UPDATE mdm_requests SET status = 'concluida', resolved_by = auth.uid(), resolved_at = now(), resolution_note = _reason
    WHERE subscription_id = b.id AND kind = 'contratacao' AND status = 'aberta';

  ELSIF _action = 'vincular_organizacao' THEN
    IF coalesce(btrim(_data->>'provider_org_id'), '') = '' THEN RAISE EXCEPTION 'Informe o identificador da organização.'; END IF;
    UPDATE mdm_subscriptions SET provider_org_id = btrim(_data->>'provider_org_id'),
      provider_customer_id = coalesce(nullif(btrim(_data->>'provider_customer_id'), ''), provider_customer_id),
      provider_subscription_id = coalesce(nullif(btrim(_data->>'provider_subscription_id'), ''), provider_subscription_id),
      updated_at = now()
    WHERE id = b.id RETURNING * INTO a;

  ELSIF _action = 'informar_aparelhos' THEN
    _n := nullif(_data->>'devices_enrolled', '')::int;
    IF _n IS NULL OR _n < 0 THEN RAISE EXCEPTION 'Informe a quantidade de aparelhos vinculados.'; END IF;
    UPDATE mdm_subscriptions SET devices_enrolled = _n, devices_source = 'administrador', devices_synced_at = now(), updated_at = now()
    WHERE id = b.id RETURNING * INTO a;

  ELSIF _action = 'proxima_cobranca' THEN
    _d := nullif(_data->>'next_charge_date', '')::date;
    UPDATE mdm_subscriptions SET next_charge_date = _d, updated_at = now() WHERE id = b.id RETURNING * INTO a;

  ELSIF _action = 'recusar' THEN
    IF b.status NOT IN ('solicitada', 'aguardando_pagamento', 'aguardando_ativacao') THEN
      RAISE EXCEPTION 'Só contratações ainda não ativas podem ser recusadas.'; END IF;
    UPDATE mdm_subscriptions SET status = 'recusada', status_note = _reason, updated_at = now()
    WHERE id = b.id RETURNING * INTO a;
    UPDATE mdm_requests SET status = 'recusada', resolved_by = auth.uid(), resolved_at = now(), resolution_note = _reason
    WHERE subscription_id = b.id AND status = 'aberta';

  ELSIF _action = 'encerrar' THEN
    -- Conclui o cancelamento no sistema. Não executa nada nos aparelhos.
    IF b.status NOT IN ('ativa', 'cancelamento_solicitado') THEN
      RAISE EXCEPTION 'Só assinaturas ativas ou com cancelamento solicitado podem ser encerradas.'; END IF;
    UPDATE mdm_subscriptions SET status = 'cancelada', canceled_at = now(),
      cancel_effective_date = coalesce(nullif(_data->>'effective_date', '')::date, cancel_effective_date,
                                       (now() AT TIME ZONE 'America/Sao_Paulo')::date),
      status_note = _reason, updated_at = now()
    WHERE id = b.id RETURNING * INTO a;
    UPDATE mdm_requests SET status = 'concluida', resolved_by = auth.uid(), resolved_at = now(), resolution_note = _reason
    WHERE subscription_id = b.id AND kind = 'cancelamento' AND status = 'aberta';
    UPDATE mdm_requests SET status = 'recusada', resolved_by = auth.uid(), resolved_at = now(),
      resolution_note = 'Assinatura encerrada.' WHERE subscription_id = b.id AND status = 'aberta';

  ELSE
    RAISE EXCEPTION 'Ação desconhecida.';
  END IF;

  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (b.store_id, auth.uid(), 'mdm_' || _action, _reason,
    to_jsonb(b) - 'contact' - 'client_token', to_jsonb(a) - 'contact' - 'client_token');
  RETURN to_jsonb(a) - 'client_token';
END $$;

-- Decide uma solicitação de mudança/cancelamento/proposta. Mudança aprovada aplica o novo retrato do plano.
CREATE OR REPLACE FUNCTION public.mdm_admin_resolve_request(_request_id uuid, _approve boolean, _note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r mdm_requests; sub mdm_subscriptions;
BEGIN
  PERFORM public.require_platform_admin();
  IF coalesce(btrim(_note), '') = '' THEN RAISE EXCEPTION 'Informe o motivo.'; END IF;
  SELECT * INTO r FROM mdm_requests WHERE id = _request_id FOR UPDATE;
  IF NOT FOUND OR r.status <> 'aberta' THEN RAISE EXCEPTION 'Solicitação não está em aberto.'; END IF;
  IF r.subscription_id IS NOT NULL THEN
    SELECT * INTO sub FROM mdm_subscriptions WHERE id = r.subscription_id FOR UPDATE;
  END IF;

  IF r.kind IN ('aumento', 'reducao') AND _approve THEN
    IF sub.status <> 'ativa' THEN RAISE EXCEPTION 'A assinatura não está ativa.'; END IF;
    IF r.kind = 'reducao' THEN
      IF sub.devices_enrolled IS NULL THEN
        RAISE EXCEPTION 'Informe ou sincronize a quantidade de aparelhos vinculados antes de reduzir.'; END IF;
      IF sub.devices_enrolled > r.to_limit THEN
        RAISE EXCEPTION 'Há % aparelhos vinculados, acima do novo limite de %.', sub.devices_enrolled, r.to_limit; END IF;
    END IF;
    UPDATE mdm_subscriptions SET plan_id = r.to_plan_id, plan_name = r.to_plan_name, device_limit = r.to_limit,
      monthly_price = r.to_price, updated_at = now() WHERE id = sub.id;
  ELSIF r.kind = 'cancelamento' AND NOT _approve THEN
    -- Pedido de cancelamento retirado/recusado: volta a ativa.
    UPDATE mdm_subscriptions SET status = 'ativa', cancel_requested_at = NULL, cancel_effective_date = NULL, updated_at = now()
    WHERE id = sub.id AND status = 'cancelamento_solicitado';
  ELSIF r.kind = 'cancelamento' AND _approve THEN
    RAISE EXCEPTION 'Para concluir o cancelamento use "Encerrar assinatura" na data prevista.';
  ELSIF r.kind = 'contratacao' THEN
    RAISE EXCEPTION 'A contratação é concluída pela ativação ou recusada pela própria assinatura.';
  END IF;

  UPDATE mdm_requests SET status = CASE WHEN _approve THEN 'concluida' ELSE 'recusada' END,
    resolved_by = auth.uid(), resolved_at = now(), resolution_note = _note WHERE id = r.id;
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (r.store_id, auth.uid(), 'mdm_solicitacao_' || CASE WHEN _approve THEN 'concluida' ELSE 'recusada' END, _note,
    jsonb_build_object('request', r.id, 'tipo', r.kind, 'limite', r.from_limit, 'valor', r.from_price),
    jsonb_build_object('limite', r.to_limit, 'valor', r.to_price, 'plano', r.to_plan_name));
END $$;

-- ---------------------------------------------------------------------------------------------------------
-- Provedor de pagamento (somente servidor, chamado pelo webhook já validado).
-- Idempotente por (provider, event_id); fora de ordem: um evento mais antigo que o último aplicado ao mesmo
-- pagamento é guardado e ignorado. Pagamento confirmado leva a "aguardando_ativacao", nunca a "ativa".
CREATE OR REPLACE FUNCTION public.mdm_payment_apply(_provider text, _event jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _eid text := _event->>'event_id'; _at timestamptz := (_event->>'occurred_at')::timestamptz;
        _pst text := _event->>'status'; _pid text := _event->>'payment_id'; sub mdm_subscriptions; pay mdm_payments; _res text;
BEGIN
  IF coalesce(_eid, '') = '' OR _at IS NULL OR coalesce(_pid, '') = '' THEN RAISE EXCEPTION 'Evento incompleto.'; END IF;
  IF _pst NOT IN ('pendente', 'pago', 'falhou', 'estornado') THEN RAISE EXCEPTION 'Status de pagamento desconhecido.'; END IF;
  BEGIN
    INSERT INTO mdm_payment_events (provider, event_id, event_type, occurred_at, payload)
    VALUES (_provider, _eid, coalesce(_event->>'type', 'payment'), _at, _event);
  EXCEPTION WHEN unique_violation THEN RETURN 'duplicado';
  END;

  SELECT * INTO sub FROM mdm_subscriptions
   WHERE (nullif(_event->>'subscription_ref', '') IS NOT NULL AND id::text = _event->>'subscription_ref')
      OR (nullif(_event->>'provider_subscription_id', '') IS NOT NULL AND provider_subscription_id = _event->>'provider_subscription_id')
   ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    UPDATE mdm_payment_events SET processed_at = now(), result = 'assinatura_nao_encontrada' WHERE provider = _provider AND event_id = _eid;
    RETURN 'assinatura_nao_encontrada';
  END IF;

  SELECT * INTO pay FROM mdm_payments WHERE source = 'provedor' AND external_id = _provider || ':' || _pid FOR UPDATE;
  IF FOUND AND pay.last_event_at >= _at THEN
    _res := 'fora_de_ordem';
  ELSE
    INSERT INTO mdm_payments (store_id, subscription_id, source, provider, external_id, amount, status, period_end, paid_at, last_event_at)
    VALUES (sub.store_id, sub.id, 'provedor', _provider, _provider || ':' || _pid, nullif(_event->>'amount', '')::numeric(12,2), _pst,
      nullif(_event->>'period_end', '')::date, CASE WHEN _pst = 'pago' THEN _at END, _at)
    ON CONFLICT (source, external_id) DO UPDATE SET status = EXCLUDED.status, amount = coalesce(EXCLUDED.amount, mdm_payments.amount),
      period_end = coalesce(EXCLUDED.period_end, mdm_payments.period_end),
      paid_at = CASE WHEN EXCLUDED.status = 'pago' THEN coalesce(mdm_payments.paid_at, EXCLUDED.paid_at) ELSE mdm_payments.paid_at END,
      last_event_at = EXCLUDED.last_event_at, updated_at = now();
    IF sub.payment_updated_at IS NULL OR sub.payment_updated_at <= _at THEN
      UPDATE mdm_subscriptions SET payment_status = _pst, payment_updated_at = _at,
        status = CASE WHEN _pst = 'pago' AND status = 'aguardando_pagamento' THEN 'aguardando_ativacao' ELSE status END,
        next_charge_date = coalesce(nullif(_event->>'next_charge_date', '')::date, next_charge_date),
        updated_at = now()
      WHERE id = sub.id;
    END IF;
    _res := 'aplicado';
  END IF;
  UPDATE mdm_payment_events SET processed_at = now(), result = _res WHERE provider = _provider AND event_id = _eid;
  RETURN _res;
END $$;

-- Quantidade de aparelhos vinda do fornecedor (servidor, com a chave do fornecedor).
CREATE OR REPLACE FUNCTION public.mdm_provider_set_devices(_subscription_id uuid, _devices int)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  UPDATE mdm_subscriptions SET devices_enrolled = _devices, devices_source = 'fornecedor', devices_synced_at = now(), updated_at = now()
  WHERE id = _subscription_id AND _devices >= 0
$$;

REVOKE ALL ON FUNCTION public.mdm_can_manage(uuid), public.mdm_open_subscription(uuid),
  public.mdm_subscribe(uuid, uuid, text, jsonb, text, text), public.mdm_request_proposal(uuid, int, text),
  public.mdm_request_change(uuid, uuid, text), public.mdm_request_cancel(uuid, text),
  public.mdm_admin_save_settings(jsonb), public.mdm_admin_save_plan(uuid, jsonb), public.mdm_admin_overview(),
  public.mdm_admin_action(uuid, text, jsonb, text), public.mdm_admin_resolve_request(uuid, boolean, text),
  public.mdm_payment_apply(text, jsonb), public.mdm_provider_set_devices(uuid, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdm_subscribe(uuid, uuid, text, jsonb, text, text), public.mdm_request_proposal(uuid, int, text),
  public.mdm_request_change(uuid, uuid, text), public.mdm_request_cancel(uuid, text),
  public.mdm_admin_save_settings(jsonb), public.mdm_admin_save_plan(uuid, jsonb), public.mdm_admin_overview(),
  public.mdm_admin_action(uuid, text, jsonb, text), public.mdm_admin_resolve_request(uuid, boolean, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mdm_can_manage(uuid), public.mdm_open_subscription(uuid),
  public.mdm_payment_apply(text, jsonb), public.mdm_provider_set_devices(uuid, int) TO service_role;
