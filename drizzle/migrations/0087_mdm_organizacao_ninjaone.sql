-- MDM: depois do pagamento confirmado, o servidor cria (ou reaproveita) a organização EXCLUSIVA da loja na NinjaOne e ativa o serviço
-- (continua a 0075, que só ativava quando alguém já tinha vinculado a organização à mão).
--   * Quem chama a NinjaOne é o servidor (mdm-provision.server.ts). Aqui ficam a trava contra execuções simultâneas, a regra de
--     quais organizações nunca podem servir a um cliente e o registro de cada tentativa.
--   * Nunca usa a organização da cortesia do proprietário (DELUCCA, vinculada em mdm_ninjaone_links / mdm_store_technical) nem a de
--     outra loja. Loja da cortesia não passa por aqui: a organização dela é escolhida à mão.
--   * Uma organização serve a uma única loja (índice único). Repetir é seguro: a organização já gravada é reaproveitada.
--   * Nenhuma cobrança é criada e nenhum comando é enviado a aparelhos.

CREATE TABLE public.mdm_org_setup (
  subscription_id uuid PRIMARY KEY REFERENCES public.mdm_subscriptions(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'criando' CHECK (state IN ('criando', 'pronta', 'falha')),
  organization_id bigint CHECK (organization_id > 0),
  attempts int NOT NULL DEFAULT 0,
  last_error text,                      -- motivo técnico, só para a equipe (nunca dados pessoais)
  claimed_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mdm_org_setup_org ON public.mdm_org_setup (organization_id) WHERE organization_id IS NOT NULL;
ALTER TABLE public.mdm_org_setup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mdm_org_setup FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.mdm_org_setup TO service_role;

-- Organizações que nunca podem ser entregues a esta loja: as da cortesia (DELUCCA) e as que já são de outra loja.
CREATE FUNCTION public.mdm_org_protected(_store_id uuid) RETURNS bigint[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') FROM (
    SELECT organization_id AS x FROM mdm_ninjaone_links
    UNION SELECT btrim(provider_org_id)::bigint FROM mdm_store_technical WHERE btrim(provider_org_id) ~ '^\d{1,18}$'
    UNION SELECT btrim(provider_org_id)::bigint FROM mdm_subscriptions WHERE store_id <> _store_id AND btrim(provider_org_id) ~ '^\d{1,18}$'
    UNION SELECT organization_id FROM mdm_org_setup WHERE store_id <> _store_id AND organization_id IS NOT NULL
  ) t $$;

-- Uma linha "pendente" ou "falha" por motivo: as repetições só somam tentativas (mesma regra da 0075).
CREATE FUNCTION public.mdm_provision_note(_store_id uuid, _subscription_id uuid, _result text, _detail text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  UPDATE mdm_provisioning SET attempts = attempts + 1, updated_at = now() WHERE id = (SELECT id FROM mdm_provisioning WHERE subscription_id = _subscription_id
    ORDER BY created_at DESC LIMIT 1) AND result = _result AND detail IS NOT DISTINCT FROM _detail;
  IF NOT FOUND THEN INSERT INTO mdm_provisioning (store_id, subscription_id, result, detail) VALUES (_store_id, _subscription_id, _result, _detail); END IF;
END $$;

-- Reserva a configuração. action: nada | ativar (organização já gravada) | manual (loja da cortesia) | ocupado | criar.
-- "criar" devolve o nome da loja e as organizações proibidas; a reserva vale 5 minutos (depois disso outra execução pode retomar).
CREATE FUNCTION public.mdm_org_claim(_subscription_id uuid, _min_gap_seconds int DEFAULT 0) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE sub mdm_subscriptions; o mdm_org_setup; _name text;
BEGIN
  SELECT * INTO sub FROM mdm_subscriptions WHERE id = _subscription_id FOR UPDATE;
  IF NOT FOUND OR sub.status <> 'aguardando_ativacao' OR sub.payment_status <> 'pago' OR sub.term_months IS NULL THEN
    RETURN jsonb_build_object('action', 'nada'); END IF;
  IF coalesce(btrim(sub.provider_org_id), '') <> '' THEN RETURN jsonb_build_object('action', 'ativar'); END IF;
  IF EXISTS (SELECT 1 FROM mdm_ninjaone_links WHERE store_id = sub.store_id)
     OR EXISTS (SELECT 1 FROM mdm_store_technical WHERE store_id = sub.store_id AND provider_org_id IS NOT NULL) THEN
    PERFORM public.mdm_provision_note(sub.store_id, sub.id, 'pendente', 'Loja com organização da cortesia: vincule a organização à mão.');
    RETURN jsonb_build_object('action', 'manual'); END IF;
  SELECT * INTO o FROM mdm_org_setup WHERE subscription_id = sub.id FOR UPDATE;
  IF FOUND AND o.state = 'criando' AND o.claimed_at > now() - interval '5 minutes' THEN RETURN jsonb_build_object('action', 'ocupado'); END IF;
  IF FOUND AND o.claimed_at > now() - make_interval(secs => greatest(_min_gap_seconds, 0)) THEN RETURN jsonb_build_object('action', 'ocupado'); END IF;
  INSERT INTO mdm_org_setup (subscription_id, store_id, state, attempts, claimed_at, updated_at) VALUES (sub.id, sub.store_id, 'criando', 1, now(), now())
  ON CONFLICT (subscription_id) DO UPDATE SET state = 'criando', attempts = mdm_org_setup.attempts + 1, claimed_at = now(), updated_at = now();
  SELECT coalesce(nullif(btrim(name), ''), 'Loja') INTO _name FROM stores WHERE id = sub.store_id;
  RETURN jsonb_build_object('action', 'criar', 'store_id', sub.store_id, 'store_name', _name, 'protected', to_jsonb(public.mdm_org_protected(sub.store_id)));
END $$;

-- Grava a organização criada ou reaproveitada e ativa. Recusa organização proibida (cortesia ou de outra loja).
CREATE FUNCTION public.mdm_org_done(_subscription_id uuid, _organization_id bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE sub mdm_subscriptions;
BEGIN
  IF _organization_id IS NULL OR _organization_id <= 0 THEN RAISE EXCEPTION 'Organização inválida.'; END IF;
  SELECT * INTO sub FROM mdm_subscriptions WHERE id = _subscription_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'desconhecida'; END IF;
  IF _organization_id = ANY (public.mdm_org_protected(sub.store_id)) THEN
    RAISE EXCEPTION 'Organização % pertence à cortesia ou a outra loja: não pode ser usada.', _organization_id; END IF;
  IF coalesce(btrim(sub.provider_org_id), '') NOT IN ('', _organization_id::text) THEN
    RAISE EXCEPTION 'A contratação já tem outra organização vinculada.'; END IF;
  UPDATE mdm_org_setup SET state = 'pronta', organization_id = _organization_id, last_error = NULL, updated_at = now() WHERE subscription_id = sub.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Configuração não reservada.'; END IF;
  IF coalesce(btrim(sub.provider_org_id), '') = '' THEN
    UPDATE mdm_subscriptions SET provider_org_id = _organization_id::text, updated_at = now() WHERE id = sub.id;
    INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
    VALUES (sub.store_id, NULL, 'mdm_organizacao_vinculada', 'Organização exclusiva da loja na NinjaOne, depois do pagamento confirmado.', NULL,
      jsonb_build_object('subscription', sub.id, 'organizacao', _organization_id));
  END IF;
  RETURN public.mdm_provision(sub.id);
END $$;

CREATE FUNCTION public.mdm_org_fail(_subscription_id uuid, _detail text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE o mdm_org_setup;
BEGIN
  UPDATE mdm_org_setup SET state = 'falha', last_error = left(_detail, 300), updated_at = now() WHERE subscription_id = _subscription_id AND state = 'criando'
  RETURNING * INTO o;
  IF FOUND THEN PERFORM public.mdm_provision_note(o.store_id, o.subscription_id, 'falha', left('NinjaOne: ' || _detail, 300)); END IF;
END $$;

REVOKE ALL ON FUNCTION public.mdm_org_protected(uuid), public.mdm_provision_note(uuid, uuid, text, text), public.mdm_org_claim(uuid, int),
  public.mdm_org_done(uuid, bigint), public.mdm_org_fail(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mdm_org_claim(uuid, int), public.mdm_org_done(uuid, bigint), public.mdm_org_fail(uuid, text) TO service_role;
