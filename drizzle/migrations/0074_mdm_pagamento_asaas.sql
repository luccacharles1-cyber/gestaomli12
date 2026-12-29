-- MDM: pagamento dos pacotes de certificados (0063) pelo Asaas Checkout, na conta da plataforma (não na conta de cada loja, 0061).
--   * Cada pacote contratado vira uma página de pagamento do Asaas com o valor exato da contratação, no Pix ou no cartão escolhido.
--   * Pagamento confirmado leva só a "aguardando ativação" (mdm_payment_apply, 0053). Nunca ativa o serviço nem mexe em aparelho.
--   * Quem confirma é o servidor, depois de ler as cobranças na API do Asaas. Voltar da página de pagamento não confirma nada.
--   * Só o servidor (service_role) lê e grava estas tabelas. A chave do Asaas fica no ambiente do servidor, nunca no banco.

CREATE TABLE public.mdm_checkout_config (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  key_tag text NOT NULL,                       -- resumo da chave conferida: trocou a chave, precisa testar e ligar de novo
  environment text NOT NULL CHECK (environment IN ('producao', 'sandbox')),
  holder text,
  active boolean NOT NULL DEFAULT false,
  tested_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
CREATE TABLE public.mdm_checkouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL REFERENCES public.mdm_subscriptions(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('producao', 'sandbox')),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  method text NOT NULL CHECK (method IN ('pix', 'cartao')),
  status text NOT NULL DEFAULT 'criando' CHECK (status IN ('criando', 'aberto', 'pago', 'revisar', 'expirado', 'cancelado', 'estornado', 'falhou')),
  asaas_id text UNIQUE,
  url text CHECK (url ~ '^https://'),
  expires_at timestamptz,
  paid_at timestamptz,
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Uma página de pagamento por contratação de cada vez: cliques repetidos caem na mesma.
CREATE UNIQUE INDEX mdm_checkouts_one_open ON public.mdm_checkouts (subscription_id) WHERE status IN ('criando', 'aberto');
CREATE INDEX mdm_checkouts_store ON public.mdm_checkouts (store_id);
ALTER TABLE public.mdm_checkout_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mdm_checkouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mdm_checkout_config, public.mdm_checkouts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.mdm_checkout_config TO service_role;
GRANT SELECT ON public.mdm_checkouts TO service_role;

-- Reserva a página de pagamento antes de chamar o Asaas. O valor sai da contratação, nunca do navegador.
CREATE FUNCTION public.mdm_checkout_begin(_store_id uuid, _environment text, _actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE sub mdm_subscriptions; c mdm_checkouts;
BEGIN
  SELECT * INTO sub FROM mdm_subscriptions WHERE store_id = _store_id AND status NOT IN ('cancelada', 'recusada') FOR UPDATE;
  IF NOT FOUND OR sub.status <> 'aguardando_pagamento' OR sub.payment_mode <> 'provedor' OR sub.term_months IS NULL THEN
    RAISE EXCEPTION 'Não há pacote aguardando pagamento online nesta loja.'; END IF;
  IF EXISTS (SELECT 1 FROM mdm_checkouts WHERE subscription_id = sub.id AND status = 'revisar') THEN
    RAISE EXCEPTION 'Há um pagamento em conferência pela equipe. Aguarde antes de pagar de novo.'; END IF;
  SELECT * INTO c FROM mdm_checkouts WHERE subscription_id = sub.id AND status IN ('criando', 'aberto') FOR UPDATE;
  IF FOUND THEN
    IF c.status = 'aberto' AND c.environment = _environment AND c.amount = sub.monthly_price AND c.method = sub.pay_method
       AND c.expires_at > now() + interval '10 minutes' THEN
      RETURN jsonb_build_object('id', c.id, 'url', c.url); END IF;
    IF c.status = 'criando' AND c.created_at > now() - interval '1 minute' THEN
      RAISE EXCEPTION 'A página de pagamento já está sendo aberta. Aguarde um minuto e tente de novo.'; END IF;
    -- "criando" antigo: o link nunca chegou a ninguém. "aberto" no fim do prazo: um pagamento de última hora ainda é achado pelo asaas_id.
    UPDATE mdm_checkouts SET status = CASE WHEN c.status = 'criando' THEN 'falhou' ELSE 'expirado' END, updated_at = now() WHERE id = c.id;
  END IF;
  INSERT INTO mdm_checkouts (store_id, subscription_id, environment, amount, method, created_by)
  VALUES (_store_id, sub.id, _environment, sub.monthly_price, sub.pay_method, _actor) RETURNING * INTO c;
  RETURN jsonb_build_object('id', c.id, 'url', NULL, 'amount', c.amount, 'method', c.method, 'quantity', sub.device_limit,
    'name', sub.plan_name, 'term', sub.term_months);
END $$;

CREATE FUNCTION public.mdm_checkout_opened(_id uuid, _asaas_id text, _url text, _expires_at timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  UPDATE mdm_checkouts SET status = 'aberto', asaas_id = _asaas_id, url = _url, expires_at = _expires_at, updated_at = now()
  WHERE id = _id AND status = 'criando';
  IF NOT FOUND THEN RAISE EXCEPTION 'A página de pagamento não está mais disponível. Tente de novo.'; END IF;
END $$;

CREATE FUNCTION public.mdm_checkout_failed(_id uuid, _note text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  UPDATE mdm_checkouts SET status = 'falhou', note = left(_note, 300), updated_at = now() WHERE id = _id AND status = 'criando' $$;

-- Aplica o que o servidor leu no Asaas. Repetir é seguro: cada situação só entra uma vez.
CREATE FUNCTION public.mdm_checkout_apply(_asaas_id text, _state text, _paid numeric) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c mdm_checkouts; sub mdm_subscriptions; _note text;
BEGIN
  IF _state NOT IN ('pendente', 'pago', 'estornado', 'revisar', 'expirado', 'cancelado') THEN RAISE EXCEPTION 'Situação desconhecida.'; END IF;
  SELECT * INTO c FROM mdm_checkouts WHERE asaas_id = _asaas_id;
  IF NOT FOUND THEN RETURN 'desconhecido'; END IF;
  -- Mesma ordem de travas de mdm_checkout_begin: assinatura, depois página de pagamento.
  SELECT * INTO sub FROM mdm_subscriptions WHERE id = c.subscription_id FOR UPDATE;
  SELECT * INTO c FROM mdm_checkouts WHERE id = c.id FOR UPDATE;

  IF _state = 'pendente' OR (_state IN ('expirado', 'cancelado') AND c.status <> 'aberto') THEN RETURN c.status; END IF;
  IF _state IN ('expirado', 'cancelado') THEN
    UPDATE mdm_checkouts SET status = _state, updated_at = now() WHERE id = c.id; RETURN _state; END IF;

  IF _state = 'pago' AND _paid IS DISTINCT FROM c.amount THEN _state := 'revisar'; _note := 'Valor pago diferente do contratado.'; END IF;
  IF _state = c.status OR (_state = 'pago' AND c.status = 'estornado') OR (_state = 'revisar' AND c.status = 'estornado') THEN RETURN c.status; END IF;

  IF _state = 'revisar' THEN
    UPDATE mdm_checkouts SET status = 'revisar', note = coalesce(_note, 'Contestação, estorno parcial ou situação incomum no Asaas.'), updated_at = now() WHERE id = c.id;
  ELSE
    UPDATE mdm_checkouts SET status = _state, paid_at = CASE WHEN _state = 'pago' THEN coalesce(paid_at, now()) ELSE paid_at END,
      note = NULL, updated_at = now() WHERE id = c.id;
    PERFORM public.mdm_payment_apply('asaas', jsonb_build_object('event_id', _asaas_id || ':' || _state || CASE WHEN c.status = 'revisar' THEN ':conferido' ELSE '' END,
      'type', 'checkout', 'occurred_at', clock_timestamp(), 'status', _state, 'payment_id', _asaas_id, 'subscription_ref', sub.id, 'amount', c.amount));
    -- Estorno de um pagamento em dobro: a contratação continua paga pelo outro.
    IF _state = 'estornado' AND EXISTS (SELECT 1 FROM mdm_checkouts WHERE subscription_id = sub.id AND status = 'pago') THEN
      UPDATE mdm_subscriptions SET payment_status = 'pago', updated_at = now() WHERE id = sub.id; END IF;
    IF _state = 'pago' AND sub.status <> 'aguardando_pagamento' THEN
      _note := 'Pago com a contratação em "' || sub.status || '": confira se é pagamento em dobro ou se precisa devolver.'; END IF;
  END IF;
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (c.store_id, NULL, 'mdm_asaas_' || _state, _note, jsonb_build_object('situacao', c.status),
    jsonb_build_object('subscription', sub.id, 'checkout', c.id, 'valor', c.amount, 'pago', _paid, 'forma', c.method, 'ambiente', c.environment));
  RETURN _state;
END $$;

-- "Trocar pacote ou forma de pagamento": volta a contratação para "iniciada". O servidor cancela antes a página no Asaas.
CREATE FUNCTION public.mdm_checkout_reset(_store_id uuid, _actor uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE sub mdm_subscriptions;
BEGIN
  SELECT * INTO sub FROM mdm_subscriptions WHERE store_id = _store_id AND status = 'aguardando_pagamento' AND payment_mode = 'provedor'
    AND term_months IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Não há pacote aguardando pagamento online nesta loja.'; END IF;
  IF EXISTS (SELECT 1 FROM mdm_checkouts WHERE subscription_id = sub.id AND (status IN ('aberto', 'pago', 'revisar')
      OR (status = 'criando' AND created_at > now() - interval '1 minute'))) THEN
    RAISE EXCEPTION 'Ainda há uma página de pagamento em andamento. Tente de novo em instantes.'; END IF;
  UPDATE mdm_subscriptions SET status = 'iniciada', payment_mode = 'manual', payment_status = 'a_combinar', payment_updated_at = now(),
    updated_at = now() WHERE id = sub.id;
  UPDATE mdm_requests SET status = 'retirada', resolved_by = _actor, resolved_at = now(), resolution_note = 'A loja voltou para escolher outro pacote.'
  WHERE subscription_id = sub.id AND kind = 'contratacao' AND status = 'aberta';
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (_store_id, _actor, 'mdm_pacote_reaberto', NULL, jsonb_build_object('subscription', sub.id, 'plano', sub.plan_name, 'valor', sub.monthly_price), NULL);
END $$;

REVOKE ALL ON FUNCTION public.mdm_checkout_begin(uuid, text, uuid), public.mdm_checkout_opened(uuid, text, text, timestamptz),
  public.mdm_checkout_failed(uuid, text), public.mdm_checkout_apply(text, text, numeric), public.mdm_checkout_reset(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdm_checkout_begin(uuid, text, uuid), public.mdm_checkout_opened(uuid, text, text, timestamptz),
  public.mdm_checkout_failed(uuid, text), public.mdm_checkout_apply(text, text, numeric), public.mdm_checkout_reset(uuid, uuid) TO service_role;
