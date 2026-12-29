-- MDM: ciclo completo do pagamento pelo Asaas (continua a 0074).
--   * Acesso: a dashboard e o cadastro de clientes/telefones só abrem com pagamento confirmado (mdm_access_ok) ou cortesia válida (0057).
--     Situação financeira (payment_status) e acesso (status) continuam separados: estorno, contestação e vencimento NÃO tiram acesso,
--     não bloqueiam nem alteram aparelho. A regra de carência e suspensão ainda não foi definida pelo dono.
--   * Limite contratado conferido também ao vincular um telefone, não só na inscrição.
--   * Cliente do Asaas guardado por loja e conta; avisos do Asaas guardados sem dados pessoais; cada tentativa de ativação registrada.
--   * Ativação depois do pagamento: automática quando a organização da loja já está vinculada; senão fica "em andamento" e pode ser
--     repetida sem nova cobrança. Não chama a NinjaOne.

CREATE FUNCTION public.mdm_access_ok(_store_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM mdm_subscriptions WHERE store_id = _store_id AND status IN ('aguardando_ativacao', 'ativa', 'cancelamento_solicitado'))
      OR public.mdm_is_complimentary(_store_id) $$;

-- Vagas ao vincular: contam telefones com vínculo ativo ou no MDM, menos os cobertos por licença de indicação (0068).
CREATE FUNCTION public.mdm_link_capacity(_store_id uuid, _phone_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE sub mdm_subscriptions; _used int;
BEGIN
  SELECT * INTO sub FROM mdm_subscriptions WHERE store_id = _store_id AND status IN ('aguardando_ativacao', 'ativa', 'cancelamento_solicitado');
  IF NOT FOUND OR public.referral_covers_phone(_phone_id) THEN RETURN; END IF; -- sem contratação paga só passa a cortesia, que não tem limite
  SELECT count(*) INTO _used FROM mdm_phones p WHERE p.store_id = _store_id AND p.id <> _phone_id AND NOT public.referral_covers_phone(p.id)
    AND (p.enrollment_status IN ('pendente', 'gerenciado') OR EXISTS (SELECT 1 FROM mdm_contracts k WHERE k.phone_id = p.id AND k.status = 'ativo'));
  IF _used >= sub.device_limit THEN
    RAISE EXCEPTION 'Limite do plano atingido: % de % telefones em uso. Peça mais certificados para vincular outro.', _used, sub.device_limit; END IF;
END $$;

DO $do$
DECLARE d text; n text;
BEGIN
  d := pg_get_functiondef('public.mdm_save_registration(uuid,text,jsonb)'::regprocedure);
  n := replace(d, $x$IF (public.mdm_open_subscription(_store_id)).id IS NULL AND NOT public.mdm_is_complimentary(_store_id) THEN
    RAISE EXCEPTION 'A loja não tem contratação de MDM.'; END IF;$x$, $x$IF NOT public.mdm_access_ok(_store_id) THEN
    RAISE EXCEPTION 'O cadastro do MDM abre depois do pagamento confirmado.'; END IF;$x$);
  IF n = d THEN RAISE EXCEPTION 'mdm_save_registration mudou: revise a 0075.'; END IF;
  d := n;
  n := replace(d, $x$  _sale := nullif(_ct->>'sale_id', '')::uuid;$x$, $x$  PERFORM public.mdm_link_capacity(_store_id, _phone);
  _sale := nullif(_ct->>'sale_id', '')::uuid;$x$);
  IF n = d THEN RAISE EXCEPTION 'mdm_save_registration mudou: revise a 0075.'; END IF;
  EXECUTE n;
END $do$;

-- Cliente da loja na conta do Asaas da plataforma. key_tag separa contas e ambientes: trocou a chave, o vínculo antigo não vale.
CREATE TABLE public.mdm_asaas_customers (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  key_tag text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('producao', 'sandbox')),
  asaas_id text NOT NULL,
  data_hash text NOT NULL,          -- resumo dos dados enviados: mudou, atualiza no Asaas. Nunca o CPF/CNPJ em si.
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, key_tag)
);
-- Avisos do Asaas sobre os pacotes: só identificadores e situação, sem o corpo recebido.
CREATE TABLE public.mdm_asaas_events (
  event_id text PRIMARY KEY CHECK (length(event_id) BETWEEN 1 AND 200),
  environment text NOT NULL CHECK (environment IN ('producao', 'sandbox')),
  event_type text NOT NULL,
  checkout_id text NOT NULL,
  payment_id text,
  status text NOT NULL DEFAULT 'recebido' CHECK (status IN ('recebido', 'processado', 'erro')),
  attempts int NOT NULL DEFAULT 0,
  result text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX mdm_asaas_events_pending ON public.mdm_asaas_events (received_at) WHERE status <> 'processado';
CREATE TABLE public.mdm_provisioning (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL REFERENCES public.mdm_subscriptions(id) ON DELETE CASCADE,
  result text NOT NULL CHECK (result IN ('ativado', 'pendente', 'falha')),
  detail text,
  actor uuid,
  attempts int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mdm_provisioning_sub ON public.mdm_provisioning (subscription_id, created_at DESC);
ALTER TABLE public.mdm_checkouts ADD COLUMN asaas_customer_id text, ADD COLUMN asaas_payment_ids text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.mdm_asaas_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mdm_asaas_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mdm_provisioning ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mdm_asaas_customers, public.mdm_asaas_events, public.mdm_provisioning FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.mdm_asaas_customers TO service_role;
GRANT SELECT ON public.mdm_asaas_events, public.mdm_provisioning TO service_role;

-- true = processar; false = este aviso já foi processado.
CREATE FUNCTION public.mdm_asaas_event_receive(_event_id text, _environment text, _type text, _checkout_id text, _payment_id text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _st text;
BEGIN
  INSERT INTO mdm_asaas_events (event_id, environment, event_type, checkout_id, payment_id, attempts)
  VALUES (_event_id, _environment, _type, _checkout_id, _payment_id, 1)
  ON CONFLICT (event_id) DO UPDATE SET attempts = mdm_asaas_events.attempts + 1 RETURNING status INTO _st;
  RETURN _st <> 'processado';
END $$;
CREATE FUNCTION public.mdm_asaas_event_finish(_event_id text, _ok boolean, _result text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  UPDATE mdm_asaas_events SET status = CASE WHEN _ok THEN 'processado' ELSE 'erro' END, result = left(_result, 200),
    processed_at = CASE WHEN _ok THEN now() END WHERE event_id = _event_id AND status <> 'processado' $$;

-- Ativação depois do pagamento. Repetir é seguro: já ativa não faz nada, e nenhuma cobrança é criada aqui.
CREATE FUNCTION public.mdm_provision(_subscription_id uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE sub mdm_subscriptions; _d text := 'Organização da loja ainda não vinculada no fornecedor.';
BEGIN
  SELECT * INTO sub FROM mdm_subscriptions WHERE id = _subscription_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'desconhecida'; END IF;
  IF sub.status = 'ativa' THEN RETURN 'ativa'; END IF;
  IF sub.status <> 'aguardando_ativacao' OR sub.payment_status <> 'pago' THEN RETURN 'nao_se_aplica'; END IF;
  IF coalesce(btrim(sub.provider_org_id), '') = '' THEN
    -- Uma linha por motivo: as repetições só somam tentativas.
    UPDATE mdm_provisioning SET attempts = attempts + 1, updated_at = now() WHERE id = (SELECT id FROM mdm_provisioning WHERE subscription_id = sub.id
      ORDER BY created_at DESC LIMIT 1) AND result = 'pendente' AND detail = _d;
    IF NOT FOUND THEN INSERT INTO mdm_provisioning (store_id, subscription_id, result, detail) VALUES (sub.store_id, sub.id, 'pendente', _d); END IF;
    RETURN 'pendente';
  END IF;
  UPDATE mdm_subscriptions SET status = 'ativa', activated_at = now(), updated_at = now() WHERE id = sub.id;
  UPDATE mdm_requests SET status = 'concluida', resolved_at = now(), resolution_note = 'Ativada depois do pagamento confirmado.'
  WHERE subscription_id = sub.id AND kind = 'contratacao' AND status = 'aberta';
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (sub.store_id, NULL, 'mdm_ativacao_automatica', 'Pagamento confirmado e organização já vinculada.', jsonb_build_object('status', sub.status), jsonb_build_object('subscription', sub.id, 'status', 'ativa'));
  RETURN 'ativa';
END $$;
CREATE FUNCTION public.mdm_provision_pending() RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; _n int := 0;
BEGIN
  FOR r IN SELECT id, store_id FROM mdm_subscriptions WHERE status = 'aguardando_ativacao' AND payment_status = 'pago' AND term_months IS NOT NULL LOOP
    BEGIN
      IF public.mdm_provision(r.id) = 'ativa' THEN _n := _n + 1; END IF;
    EXCEPTION WHEN others THEN
      INSERT INTO mdm_provisioning (store_id, subscription_id, result, detail) VALUES (r.store_id, r.id, 'falha', left(SQLERRM, 300));
    END;
  END LOOP;
  RETURN _n;
END $$;
-- Toda ativação fica registrada, automática ou pelo administrador (mdm_admin_action 'ativar').
CREATE FUNCTION public.mdm_provision_log() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  INSERT INTO mdm_provisioning (store_id, subscription_id, result, actor) VALUES (NEW.store_id, NEW.id, 'ativado', NEW.activated_by);
  RETURN NULL;
END $$;
CREATE TRIGGER mdm_provision_log AFTER UPDATE OF status ON public.mdm_subscriptions FOR EACH ROW
  WHEN (NEW.status = 'ativa' AND OLD.status = 'aguardando_ativacao') EXECUTE FUNCTION public.mdm_provision_log();

-- Ids das cobranças lidas no Asaas e do cliente usado na página (só servidor).
CREATE FUNCTION public.mdm_checkout_refs(_asaas_id text, _payment_ids text[], _customer_id text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  UPDATE mdm_checkouts SET asaas_payment_ids = CASE WHEN cardinality(_payment_ids) > 0 THEN _payment_ids ELSE asaas_payment_ids END,
    asaas_customer_id = coalesce(_customer_id, asaas_customer_id) WHERE asaas_id = _asaas_id $$;

-- Depois de confirmar, tenta ativar. Falha na ativação nunca desfaz o pagamento.
ALTER FUNCTION public.mdm_checkout_apply(text, text, numeric) RENAME TO mdm_checkout_apply_core;
CREATE FUNCTION public.mdm_checkout_apply(_asaas_id text, _state text, _paid numeric) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _r text := public.mdm_checkout_apply_core(_asaas_id, _state, _paid); c mdm_checkouts;
BEGIN
  IF _r = 'pago' THEN
    SELECT * INTO c FROM mdm_checkouts WHERE asaas_id = _asaas_id;
    BEGIN
      PERFORM public.mdm_provision(c.subscription_id);
    EXCEPTION WHEN others THEN
      INSERT INTO mdm_provisioning (store_id, subscription_id, result, detail) VALUES (c.store_id, c.subscription_id, 'falha', left(SQLERRM, 300));
    END;
  END IF;
  RETURN _r;
END $$;

REVOKE ALL ON FUNCTION public.mdm_access_ok(uuid), public.mdm_link_capacity(uuid, uuid), public.mdm_asaas_event_receive(text, text, text, text, text),
  public.mdm_asaas_event_finish(text, boolean, text), public.mdm_provision(uuid), public.mdm_provision_pending(), public.mdm_provision_log(),
  public.mdm_checkout_refs(text, text[], text), public.mdm_checkout_apply_core(text, text, numeric), public.mdm_checkout_apply(text, text, numeric)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mdm_asaas_event_receive(text, text, text, text, text), public.mdm_asaas_event_finish(text, boolean, text),
  public.mdm_provision_pending(), public.mdm_checkout_refs(text, text[], text), public.mdm_checkout_apply(text, text, numeric) TO service_role;
