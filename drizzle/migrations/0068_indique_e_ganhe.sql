-- "Indique e ganhe": 1 loja indicada que paga a primeira mensalidade elegível do Gestão = 1 licença MDM (1 aparelho) por 12 meses.
--   * Código por loja (aleatório). O link abre /cadastro?ref=CODIGO; referral_visit devolve um comprovante assinado (código + data)
--     que o navegador guarda e a conta leva no cadastro. create_store confere a assinatura e a janela de 30 dias e grava o vínculo
--     uma única vez. Nenhuma função altera o vínculo depois.
--   * Mensalidades do Gestão: platform_payments / platform_payment_events, gravadas só pelo webhook assinado (service_role) ou pelo
--     administrador (pagamento conferido fora do sistema, com referência). Nenhum provedor está integrado ainda.
--   * Concessão automática só com planos elegíveis configurados (referral_rules, versionada). Uma recompensa por loja indicada e por
--     pagamento (UNIQUE). Estorno e chargeback só mandam para análise; nada é executado em aparelhos.
--   * A licença cobre um telefone de mdm_phones à parte das vagas do plano. Só fica ativa quando o fornecedor ou o administrador
--     confirma o aparelho (com o identificador no fornecedor); os 12 meses contam dessa confirmação.
--   * Tabelas sem políticas: leitura e escrita só pelas funções daqui, que conferem a loja ou o papel.

-- ===== Mensalidades do Gestão =====
CREATE TABLE public.platform_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  plan_id uuid REFERENCES public.plans(id),
  source text NOT NULL CHECK (source IN ('provedor', 'manual')),
  provider text,
  external_id text NOT NULL,
  amount numeric(12,2) CHECK (amount >= 0),
  expected_amount numeric(12,2),
  status text NOT NULL CHECK (status IN ('pendente', 'pago', 'falhou', 'estornado', 'chargeback')),
  paid_at timestamptz,
  period_end date,
  last_event_at timestamptz NOT NULL,
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, external_id)
);
CREATE INDEX platform_payments_store ON public.platform_payments (store_id, created_at DESC);

CREATE TABLE public.platform_payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  event_id text NOT NULL,
  status text NOT NULL,
  external_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  result text,
  UNIQUE (provider, event_id)
);

-- ===== Programa =====
CREATE TABLE public.referral_program (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT true, -- novas indicações
  secret text NOT NULL DEFAULT encode(extensions.gen_random_bytes(32), 'hex'), -- assina os comprovantes de visita
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO public.referral_program (id) VALUES (1);

-- Cada mudança de planos cria uma versão. Sem versão, ou com lista vazia, a concessão automática fica desligada.
CREATE TABLE public.referral_rules (
  version int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  plan_ids uuid[] NOT NULL,
  license_months int NOT NULL DEFAULT 12 CHECK (license_months BETWEEN 1 AND 60),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid
);

CREATE TABLE public.referral_codes (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-HJ-NP-Z2-9]{10}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  referred_store_id uuid UNIQUE REFERENCES public.stores(id) ON DELETE SET NULL,
  referred_name text NOT NULL,
  origin text NOT NULL CHECK (origin IN ('link_navegador', 'link_conta')),
  visited_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'aguardando_pagamento' CHECK (status IN ('aguardando_pagamento', 'pagamento_confirmado', 'invalida')),
  issue text CHECK (issue IN ('sem_regra', 'plano_nao_elegivel', 'valor_invalido', 'mesma_empresa', 'empresa_ja_cadastrada', 'erro_concessao')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (referrer_store_id <> referred_store_id)
);
CREATE INDEX referrals_referrer ON public.referrals (referrer_store_id, created_at DESC);

CREATE TABLE public.referral_rewards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  referral_id uuid NOT NULL UNIQUE REFERENCES public.referrals(id) ON DELETE CASCADE,
  payment_id uuid UNIQUE REFERENCES public.platform_payments(id) ON DELETE SET NULL,
  rule_version int NOT NULL REFERENCES public.referral_rules(version),
  license_months int NOT NULL,
  status text NOT NULL CHECK (status IN ('disponivel', 'processando', 'ativa', 'expirada', 'em_analise', 'revogada', 'falha_ativacao')),
  status_before_review text CHECK (status_before_review IN ('disponivel', 'processando', 'ativa', 'expirada', 'falha_ativacao')),
  review_reason text CHECK (review_reason IN ('sem_documento', 'valor_divergente', 'estorno', 'chargeback')),
  granted_at timestamptz NOT NULL DEFAULT now(),
  activation_requested_at timestamptz,
  activation_requested_by uuid,
  activated_at timestamptz,
  expires_at timestamptz,
  phone_id uuid REFERENCES public.mdm_phones(id) ON DELETE SET NULL,
  provider_device_id text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'ativa' OR (activated_at IS NOT NULL AND expires_at IS NOT NULL AND provider_device_id IS NOT NULL))
);
CREATE INDEX referral_rewards_store ON public.referral_rewards (store_id, granted_at DESC);
-- Um telefone só pode estar coberto por uma licença por vez.
CREATE UNIQUE INDEX referral_rewards_one_phone ON public.referral_rewards (phone_id)
  WHERE status IN ('processando', 'ativa') OR (status = 'em_analise' AND status_before_review IN ('processando', 'ativa'));

CREATE TABLE public.referral_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  referral_id uuid REFERENCES public.referrals(id) ON DELETE CASCADE,
  store_id uuid REFERENCES public.stores(id) ON DELETE CASCADE,
  payment_id uuid REFERENCES public.platform_payments(id) ON DELETE SET NULL,
  kind text NOT NULL,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX referral_events_referral ON public.referral_events (referral_id, id DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['platform_payments', 'platform_payment_events', 'referral_program', 'referral_rules', 'referral_codes',
                           'referrals', 'referral_rewards', 'referral_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $$;

-- ===== Auxiliares internos =====
CREATE FUNCTION public.referral_log(_referral uuid, _store uuid, _payment uuid, _kind text, _detail text DEFAULT NULL) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  INSERT INTO referral_events (referral_id, store_id, payment_id, kind, detail) VALUES (_referral, _store, _payment, _kind, _detail)
$$;

-- Identidade da empresa: raiz do CNPJ (filiais são a mesma empresa; aceita o CNPJ alfanumérico) ou CPF. Inválido = sem documento.
CREATE FUNCTION public.referral_doc_key(_doc text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE WHEN d ~ '^(.)\1*$' THEN NULL
              WHEN d ~ '^[0-9A-Z]{12}[0-9]{2}$' THEN 'J' || left(d, 8)
              WHEN d ~ '^[0-9]{11}$' THEN 'F' || d END
  FROM (SELECT regexp_replace(upper(coalesce(_doc, '')), '[^0-9A-Z]', '', 'g') AS d) x
$$;

CREATE FUNCTION public.referral_code_for(_store_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _code text; _b bytea; _abc constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
BEGIN
  LOOP
    SELECT code INTO _code FROM referral_codes WHERE store_id = _store_id;
    IF FOUND THEN RETURN _code; END IF;
    _b := extensions.gen_random_bytes(10);
    SELECT string_agg(substr(_abc, (get_byte(_b, i) & 31) + 1, 1), '') INTO _code FROM generate_series(0, 9) i;
    INSERT INTO referral_codes (store_id, code) VALUES (_store_id, _code) ON CONFLICT DO NOTHING;
  END LOOP;
END $$;

CREATE FUNCTION public.referral_sign(_payload text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT encode(extensions.hmac(_payload, secret, 'sha256'), 'hex') FROM referral_program WHERE id = 1
$$;

-- Comprovante válido → loja indicadora e data da visita. Assinatura errada, data futura ou mais de 30 dias = nada.
CREATE FUNCTION public.referral_read_token(_token text, OUT store_id uuid, OUT visited_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p text[]; _at timestamptz;
BEGIN
  IF _token IS NULL OR length(_token) > 120 OR _token !~ '^[A-HJ-NP-Z2-9]{10}\.[0-9]{10}\.[0-9a-f]{64}$' THEN RETURN; END IF;
  p := string_to_array(_token, '.');
  IF public.referral_sign(p[1] || '.' || p[2]) IS DISTINCT FROM p[3] THEN RETURN; END IF;
  _at := to_timestamp(p[2]::bigint);
  IF _at > now() + interval '1 minute' OR _at < now() - interval '30 days' THEN RETURN; END IF;
  SELECT c.store_id, _at INTO store_id, visited_at FROM referral_codes c WHERE c.code = p[1];
END $$;

-- ===== Link público =====
-- Só leitura: não grava nada, não diz de quem é o código. Inválido ou programa pausado = {valid: false} e o cadastro segue normal.
CREATE FUNCTION public.referral_visit(_code text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _c text := upper(btrim(left(coalesce(_code, ''), 40))); _p text;
BEGIN
  IF _c !~ '^[A-HJ-NP-Z2-9]{10}$' OR NOT EXISTS (SELECT 1 FROM referral_codes WHERE code = _c)
     OR NOT (SELECT enabled FROM referral_program WHERE id = 1) THEN
    RETURN jsonb_build_object('valid', false); END IF;
  _p := _c || '.' || extract(epoch FROM now())::bigint;
  RETURN jsonb_build_object('valid', true, 'token', _p || '.' || public.referral_sign(_p), 'expires_at', now() + interval '30 days');
END $$;

-- ===== Vínculo na criação da loja =====
CREATE FUNCTION public.referral_attach(_store_id uuid, _browser_token text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; _id uuid; _why text;
BEGIN
  -- Vale a primeira visita válida, venha do navegador ou da conta (cadastro confirmado em outro aparelho).
  SELECT t.store_id, t.visited_at, s.origin INTO r
  FROM (VALUES (_browser_token, 'link_navegador'),
               ((SELECT raw_user_meta_data->>'referral' FROM auth.users WHERE id = auth.uid()), 'link_conta')) s(token, origin),
       LATERAL public.referral_read_token(s.token) t
  WHERE t.store_id IS NOT NULL ORDER BY t.visited_at, s.origin DESC LIMIT 1;
  IF r.store_id IS NULL THEN RETURN; END IF;
  IF NOT (SELECT enabled FROM referral_program WHERE id = 1) THEN _why := 'programa_pausado';
  ELSIF EXISTS (SELECT 1 FROM store_members WHERE store_id = r.store_id AND user_id = auth.uid()) THEN _why := 'autoindicacao';
  ELSIF EXISTS (SELECT 1 FROM stores WHERE created_by = auth.uid() AND id <> _store_id)
     OR EXISTS (SELECT 1 FROM store_members WHERE user_id = auth.uid() AND role = 'owner' AND store_id <> _store_id) THEN
    _why := 'cliente_ja_cadastrado';
  END IF;
  IF _why IS NOT NULL THEN PERFORM public.referral_log(NULL, r.store_id, NULL, 'indicacao_recusada', _why); RETURN; END IF;
  INSERT INTO referrals (referrer_store_id, referred_store_id, referred_name, origin, visited_at)
  SELECT r.store_id, _store_id, s.name, r.origin, r.visited_at FROM stores s WHERE s.id = _store_id
  RETURNING id INTO _id;
  PERFORM public.referral_log(_id, r.store_id, NULL, 'indicacao_registrada', r.origin);
END $$;

-- Mesma função de antes, com o comprovante opcional. Falha na indicação nunca impede criar a loja.
DROP FUNCTION public.create_store(text);
CREATE FUNCTION public.create_store(_name text, _referral text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _id uuid; _email text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF _name IS NULL OR length(trim(_name)) = 0 THEN RAISE EXCEPTION 'Nome da loja obrigatório'; END IF;
  _email := auth.jwt() ->> 'email';
  INSERT INTO public.stores(name, created_by, email) VALUES (trim(_name), auth.uid(), _email) RETURNING id INTO _id;
  INSERT INTO public.store_members(store_id, user_id, email, role, can_view_costs, can_view_finance, can_give_discounts, can_approve_evaluations, can_manage_inventory, can_manage_team)
  VALUES (_id, auth.uid(), _email, 'owner', true, true, true, true, true, true);
  INSERT INTO public.store_subscriptions(store_id) VALUES (_id);
  BEGIN
    PERFORM public.referral_attach(_id, _referral);
  EXCEPTION WHEN others THEN RAISE WARNING 'indicação da loja % não registrada: %', _id, SQLERRM;
  END;
  RETURN _id;
END $$;

-- ===== Concessão =====
CREATE FUNCTION public.referral_process_payment(_payment_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE pay platform_payments; ref referrals; ru referral_rules; _doc text; _review text; _issue text; _reward uuid;
BEGIN
  SELECT * INTO pay FROM platform_payments WHERE id = _payment_id;
  IF NOT FOUND OR pay.status <> 'pago' THEN RETURN 'pagamento_nao_confirmado'; END IF;
  SELECT * INTO ref FROM referrals WHERE referred_store_id = pay.store_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'sem_indicacao'; END IF;
  IF EXISTS (SELECT 1 FROM referral_rewards WHERE referral_id = ref.id) THEN RETURN 'ja_concedida'; END IF;
  IF ref.status = 'invalida' THEN RETURN 'invalida'; END IF;

  SELECT * INTO ru FROM referral_rules ORDER BY version DESC LIMIT 1;
  _doc := public.referral_doc_key((SELECT document FROM stores WHERE id = ref.referred_store_id));
  IF ru.version IS NULL OR cardinality(ru.plan_ids) = 0 THEN _issue := 'sem_regra';
  ELSIF pay.plan_id IS NULL OR NOT pay.plan_id = ANY (ru.plan_ids) THEN _issue := 'plano_nao_elegivel';
  ELSIF coalesce(pay.amount, 0) <= 0 THEN _issue := 'valor_invalido';
  ELSIF _doc = public.referral_doc_key((SELECT document FROM stores WHERE id = ref.referrer_store_id))
     OR EXISTS (SELECT 1 FROM store_members a JOIN store_members b ON b.user_id = a.user_id
                WHERE a.store_id = ref.referrer_store_id AND b.store_id = ref.referred_store_id AND a.role = 'owner' AND b.role = 'owner') THEN
    _issue := 'mesma_empresa';
  ELSIF _doc IS NOT NULL AND EXISTS (SELECT 1 FROM stores s JOIN stores me ON me.id = ref.referred_store_id
                WHERE s.id <> me.id AND s.created_at < me.created_at AND public.referral_doc_key(s.document) = _doc) THEN
    _issue := 'empresa_ja_cadastrada';
  END IF;
  IF _issue IS NOT NULL THEN
    UPDATE referrals SET issue = _issue, updated_at = now(),
      status = CASE WHEN _issue IN ('mesma_empresa', 'empresa_ja_cadastrada') THEN 'invalida' ELSE status END WHERE id = ref.id;
    PERFORM public.referral_log(ref.id, ref.referrer_store_id, pay.id, 'recompensa_nao_concedida', _issue);
    RETURN _issue;
  END IF;

  _review := CASE WHEN _doc IS NULL THEN 'sem_documento'
                  WHEN pay.expected_amount IS NOT NULL AND pay.amount < pay.expected_amount THEN 'valor_divergente' END;
  INSERT INTO referral_rewards (store_id, referral_id, payment_id, rule_version, license_months, status, status_before_review, review_reason)
  VALUES (ref.referrer_store_id, ref.id, pay.id, ru.version, ru.license_months,
    CASE WHEN _review IS NULL THEN 'disponivel' ELSE 'em_analise' END, CASE WHEN _review IS NOT NULL THEN 'disponivel' END, _review)
  ON CONFLICT DO NOTHING RETURNING id INTO _reward;
  IF _reward IS NULL THEN RETURN 'ja_concedida'; END IF;
  UPDATE referrals SET status = 'pagamento_confirmado', issue = NULL, updated_at = now() WHERE id = ref.id;
  PERFORM public.referral_log(ref.id, ref.referrer_store_id, pay.id, 'recompensa_concedida', coalesce(_review, 'disponivel'));
  RETURN CASE WHEN _review IS NULL THEN 'concedida' ELSE 'em_analise' END;
END $$;

-- Efeitos de um pagamento já gravado. A indicação roda à parte: se falhar, o pagamento continua registrado e o erro fica visível.
CREATE FUNCTION public.platform_payment_effects(_payment_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE pay platform_payments; r record;
BEGIN
  SELECT * INTO pay FROM platform_payments WHERE id = _payment_id;
  IF pay.status = 'pago' THEN
    UPDATE store_subscriptions SET billing_status = 'active',
      paid_period_start = CASE WHEN paid_period_start IS NULL OR pay.paid_at::date > paid_period_start THEN pay.paid_at::date ELSE paid_period_start END,
      paid_period_end = greatest(paid_period_end, pay.period_end), next_due_date = greatest(next_due_date, pay.period_end), updated_at = now()
    WHERE store_id = pay.store_id;
  END IF;
  BEGIN
    IF pay.status = 'pago' THEN
      PERFORM public.referral_process_payment(pay.id);
    ELSIF pay.status IN ('estornado', 'chargeback') THEN
      SELECT w.id, w.status, w.referral_id, w.store_id INTO r FROM referral_rewards w WHERE w.payment_id = pay.id FOR UPDATE;
      IF FOUND THEN
        UPDATE referral_rewards SET status_before_review = CASE WHEN status = 'em_analise' THEN status_before_review ELSE status END,
          status = 'em_analise', review_reason = CASE pay.status WHEN 'estornado' THEN 'estorno' ELSE 'chargeback' END, updated_at = now()
        WHERE id = r.id AND status <> 'revogada';
        PERFORM public.referral_log(r.referral_id, r.store_id, pay.id, 'pagamento_' || pay.status, 'Recompensa estava: ' || r.status);
      END IF;
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'indicação: pagamento % não processado: %', pay.id, SQLERRM;
    UPDATE referrals SET issue = 'erro_concessao', updated_at = now() WHERE referred_store_id = pay.store_id;
    INSERT INTO referral_events (referral_id, store_id, payment_id, kind, detail)
    SELECT id, referrer_store_id, pay.id, 'erro_concessao', left(SQLERRM, 300) FROM referrals WHERE referred_store_id = pay.store_id;
  END;
END $$;

-- Webhook validado (service_role). Idempotente por evento; eventos antigos não desfazem os novos.
CREATE FUNCTION public.platform_payment_apply(_provider text, _event jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _eid text := _event->>'event_id'; _at timestamptz := (_event->>'occurred_at')::timestamptz; _st text := _event->>'status';
  _pid text := _event->>'payment_id'; _ref text := nullif(_event->>'store_ref', ''); _sid text := nullif(_event->>'provider_subscription_id', '');
  sub store_subscriptions; pay platform_payments; _ext text; _res text;
BEGIN
  IF coalesce(_provider, '') = '' OR coalesce(_eid, '') = '' OR _at IS NULL OR coalesce(_pid, '') = '' THEN RAISE EXCEPTION 'Evento incompleto.'; END IF;
  IF _st IS NULL OR _st NOT IN ('pendente', 'pago', 'falhou', 'estornado', 'chargeback') THEN RAISE EXCEPTION 'Status de pagamento desconhecido.'; END IF;
  _ext := _provider || ':' || _pid;
  INSERT INTO platform_payment_events (provider, event_id, status, external_id, occurred_at) VALUES (_provider, _eid, _st, _ext, _at)
  ON CONFLICT (provider, event_id) DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicado'; END IF;

  -- Loja e assinatura precisam ser a mesma; a assinatura do provedor, quando já vinculada, também precisa conferir.
  SELECT * INTO sub FROM store_subscriptions s
   WHERE (_ref IS NOT NULL OR _sid IS NOT NULL)
     AND (_ref IS NULL OR s.store_id::text = _ref)
     AND (_sid IS NULL OR (s.external_subscription_id = _sid AND s.provider = _provider)
          OR (_ref IS NOT NULL AND s.external_subscription_id IS NULL))
   LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN _res := 'assinatura_nao_corresponde';
  ELSE
    SELECT * INTO pay FROM platform_payments WHERE source = 'provedor' AND external_id = _ext;
    IF FOUND AND pay.store_id <> sub.store_id THEN _res := 'loja_nao_corresponde';
    ELSIF FOUND AND pay.last_event_at >= _at THEN _res := 'fora_de_ordem';
    ELSE
      INSERT INTO platform_payments AS p (store_id, plan_id, source, provider, external_id, amount, expected_amount, status, paid_at, period_end, last_event_at)
      VALUES (sub.store_id, sub.plan_id, 'provedor', _provider, _ext, nullif(_event->>'amount', '')::numeric(12,2), sub.contracted_price, _st,
        CASE WHEN _st = 'pago' THEN _at END, nullif(_event->>'period_end', '')::date, _at)
      ON CONFLICT (source, external_id) DO UPDATE SET status = EXCLUDED.status, amount = coalesce(EXCLUDED.amount, p.amount),
        period_end = coalesce(EXCLUDED.period_end, p.period_end), paid_at = coalesce(p.paid_at, EXCLUDED.paid_at),
        last_event_at = EXCLUDED.last_event_at, updated_at = now()
      RETURNING * INTO pay;
      PERFORM public.platform_payment_effects(pay.id);
      _res := 'aplicado';
    END IF;
  END IF;
  UPDATE platform_payment_events SET result = _res WHERE provider = _provider AND event_id = _eid;
  RETURN _res;
END $$;

-- Mensalidade recebida fora do sistema e conferida pelo administrador (contexto da loja aberto, referência única, auditada).
CREATE FUNCTION public.admin_platform_payment(_store_id uuid, _reference text, _amount numeric, _paid_on date, _period_end date, _reason text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE sub store_subscriptions; _id uuid; _r text := btrim(coalesce(_reference, ''));
BEGIN
  PERFORM public.require_platform_admin(); PERFORM public.admin_require_store_context(_store_id);
  IF length(btrim(coalesce(_reason, ''))) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Informe o motivo (5 a 500 caracteres).'; END IF;
  IF length(_r) NOT BETWEEN 3 AND 100 THEN RAISE EXCEPTION 'Informe a referência do pagamento (3 a 100 caracteres).'; END IF;
  IF _amount IS NULL OR _amount <= 0 THEN RAISE EXCEPTION 'Informe o valor pago.'; END IF;
  IF _paid_on IS NULL OR _paid_on > (now() AT TIME ZONE 'America/Sao_Paulo')::date THEN RAISE EXCEPTION 'Data do pagamento inválida.'; END IF;
  IF _period_end IS NOT NULL AND _period_end < _paid_on THEN RAISE EXCEPTION 'O período pago termina antes do pagamento.'; END IF;
  SELECT * INTO sub FROM store_subscriptions WHERE store_id = _store_id FOR UPDATE;
  IF sub.plan_id IS NULL THEN RAISE EXCEPTION 'Vincule um plano à loja antes de registrar a mensalidade.'; END IF;
  INSERT INTO platform_payments (store_id, plan_id, source, external_id, amount, expected_amount, status, paid_at, period_end, last_event_at, note, created_by)
  VALUES (_store_id, sub.plan_id, 'manual', _store_id || ':' || lower(_r), _amount, sub.contracted_price, 'pago',
    (_paid_on + time '12:00') AT TIME ZONE 'America/Sao_Paulo', _period_end, now(), _r, auth.uid())
  ON CONFLICT (source, external_id) DO NOTHING RETURNING id INTO _id;
  IF _id IS NULL THEN RAISE EXCEPTION 'Já existe um pagamento com esta referência nesta loja.'; END IF;
  INSERT INTO admin_audit (store_id, actor, action, reason, after) VALUES (_store_id, auth.uid(), 'mensalidade_registrada', btrim(_reason),
    jsonb_build_object('pagamento', _id, 'referencia', _r, 'valor', _amount, 'pago_em', _paid_on, 'periodo_ate', _period_end));
  PERFORM public.platform_payment_effects(_id);
  RETURN _id;
END $$;

CREATE FUNCTION public.admin_platform_payment_reverse(_payment_id uuid, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE pay platform_payments;
BEGIN
  PERFORM public.require_platform_admin();
  SELECT * INTO pay FROM platform_payments WHERE id = _payment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pagamento não encontrado.'; END IF;
  PERFORM public.admin_require_store_context(pay.store_id);
  IF length(btrim(coalesce(_reason, ''))) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Informe o motivo (5 a 500 caracteres).'; END IF;
  IF pay.source <> 'manual' OR pay.status <> 'pago' THEN RAISE EXCEPTION 'Só pagamentos registrados à mão e ainda pagos podem ser estornados aqui.'; END IF;
  UPDATE platform_payments SET status = 'estornado', last_event_at = now(), updated_at = now() WHERE id = pay.id;
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after) VALUES (pay.store_id, auth.uid(), 'mensalidade_estornada', btrim(_reason),
    jsonb_build_object('pagamento', pay.id, 'status', pay.status), jsonb_build_object('status', 'estornado'));
  PERFORM public.platform_payment_effects(pay.id);
END $$;

CREATE FUNCTION public.admin_platform_payments(_store_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin(); PERFORM public.admin_require_store_context(_store_id);
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'source', p.source, 'provider', p.provider, 'reference', coalesce(p.note, p.external_id),
      'amount', p.amount, 'status', p.status, 'paid_at', p.paid_at, 'period_end', p.period_end, 'plan', pl.name) ORDER BY p.created_at DESC)
    FROM platform_payments p LEFT JOIN plans pl ON pl.id = p.plan_id WHERE p.store_id = _store_id), '[]');
END $$;

-- ===== Licença ↔ módulo MDM =====
-- Telefones cobertos por licença de indicação não ocupam vaga do plano contratado.
CREATE FUNCTION public.referral_covers_phone(_phone_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM referral_rewards WHERE phone_id = _phone_id
    AND CASE WHEN status = 'em_analise' THEN status_before_review ELSE status END IN ('processando', 'ativa')
    AND (expires_at IS NULL OR expires_at > now()))
$$;
CREATE FUNCTION public.referral_managed_count(_store_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT count(*)::int FROM mdm_phones WHERE store_id = _store_id AND enrollment_status = 'gerenciado' AND public.referral_covers_phone(id)
$$;
CREATE OR REPLACE FUNCTION public.mdm_slots_used(_store_id uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT count(*)::int FROM mdm_phones WHERE store_id = _store_id AND enrollment_status IN ('pendente', 'gerenciado')
    AND NOT public.referral_covers_phone(id) $$;

-- A contagem do fornecedor inclui todos os aparelhos da organização: desconta os cobertos por licença.
DO $do$
DECLARE d text; n text;
BEGIN
  d := pg_get_functiondef('public.mdm_phone_request_enroll(uuid)'::regprocedure);
  n := replace(d, 'coalesce(sub.devices_enrolled, 0)', 'coalesce(sub.devices_enrolled, 0) - public.referral_managed_count(p.store_id)');
  IF n = d THEN RAISE EXCEPTION 'mdm_phone_request_enroll mudou: revise a 0068.'; END IF;
  EXECUTE n;
  d := pg_get_functiondef('public.mdm_subscriptions_capacity_guard()'::regprocedure);
  n := replace(d, 'coalesce(NEW.devices_enrolled, 0)', 'coalesce(NEW.devices_enrolled, 0) - public.referral_managed_count(NEW.store_id)');
  IF n = d THEN RAISE EXCEPTION 'mdm_subscriptions_capacity_guard mudou: revise a 0068.'; END IF;
  EXECUTE n;
  d := pg_get_functiondef('public.mdm_request_change(uuid,uuid,text)'::regprocedure);
  n := replace(d, 'coalesce(sub.devices_enrolled, 0)', 'coalesce(sub.devices_enrolled, 0) - public.referral_managed_count(_store_id)');
  IF n = d THEN RAISE EXCEPTION 'mdm_request_change mudou: revise a 0068.'; END IF;
  EXECUTE n;
END $do$;

-- A situação do telefone (fornecedor ou administrador) decide a licença; os 12 meses contam da confirmação, no servidor.
CREATE FUNCTION public.referral_phone_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE w referral_rewards; _to text;
BEGIN
  SELECT * INTO w FROM referral_rewards WHERE phone_id = NEW.id
    AND (status = 'processando' OR (status = 'em_analise' AND status_before_review = 'processando')) FOR UPDATE;
  IF NOT FOUND OR NEW.enrollment_status = 'pendente' THEN RETURN NULL; END IF;
  IF NEW.enrollment_status = 'gerenciado' THEN
    IF coalesce(btrim(NEW.provider_device_id), '') = '' THEN
      RAISE EXCEPTION 'Licença de indicação: informe o identificador do aparelho no fornecedor para confirmar a ativação.'; END IF;
    _to := 'ativa';
    UPDATE referral_rewards SET activated_at = now(), expires_at = now() + make_interval(months => w.license_months),
      provider_device_id = NEW.provider_device_id,
      status = CASE WHEN w.status = 'processando' THEN _to ELSE status END,
      status_before_review = CASE WHEN w.status = 'em_analise' THEN _to END, updated_at = now() WHERE id = w.id;
  ELSE
    _to := 'falha_ativacao';
    UPDATE referral_rewards SET status = CASE WHEN w.status = 'processando' THEN _to ELSE status END,
      status_before_review = CASE WHEN w.status = 'em_analise' THEN _to END, updated_at = now() WHERE id = w.id;
  END IF;
  PERFORM public.referral_log(w.referral_id, w.store_id, NULL, 'licenca_' || _to, NEW.status_source);
  RETURN NULL;
END $$;
CREATE TRIGGER referral_phone_status AFTER UPDATE OF enrollment_status ON public.mdm_phones
  FOR EACH ROW WHEN (OLD.enrollment_status IS DISTINCT FROM NEW.enrollment_status) EXECUTE FUNCTION public.referral_phone_status();

CREATE FUNCTION public.referral_expire() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  UPDATE referral_rewards SET status = 'expirada', updated_at = now() WHERE status = 'ativa' AND expires_at <= now()
$$;

-- ===== Lojista =====
CREATE FUNCTION public.referral_overview(_store_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.is_store_member(_store_id) THEN RAISE EXCEPTION 'Sem acesso a esta loja.'; END IF;
  PERFORM public.referral_expire();
  RETURN (WITH r AS (
      SELECT f.id, f.referred_name, f.created_at, f.status, w.status AS reward_status, w.granted_at
      FROM referrals f LEFT JOIN referral_rewards w ON w.referral_id = f.id WHERE f.referrer_store_id = _store_id)
    SELECT jsonb_build_object(
      'code', public.referral_code_for(_store_id),
      'enabled', (SELECT enabled FROM referral_program WHERE id = 1),
      'registered', count(*),
      'paid', count(*) FILTER (WHERE status = 'pagamento_confirmado'),
      'granted', count(*) FILTER (WHERE reward_status NOT IN ('em_analise', 'revogada')),
      'waiting', count(*) FILTER (WHERE status = 'aguardando_pagamento'),
      'referrals', coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', referred_name, 'created_at', created_at, 'status', status,
        'reward_status', reward_status, 'granted_at', CASE WHEN reward_status NOT IN ('em_analise', 'revogada') THEN granted_at END) ORDER BY created_at DESC), '[]'))
    FROM r);
END $$;

CREATE FUNCTION public.referral_licenses(_store_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _can boolean;
BEGIN
  IF NOT public.is_store_member(_store_id) THEN RAISE EXCEPTION 'Sem acesso a esta loja.'; END IF;
  PERFORM public.referral_expire();
  _can := public.mdm_can_manage(_store_id) AND public.has_store_permission(_store_id, 'mdm_clients');
  RETURN jsonb_build_object('can_activate', _can,
    'licenses', coalesce((SELECT jsonb_agg(jsonb_build_object('id', w.id, 'status', w.status, 'months', w.license_months, 'referred', f.referred_name,
        'granted_at', w.granted_at, 'requested_at', w.activation_requested_at, 'activated_at', w.activated_at, 'expires_at', w.expires_at,
        'phone', p.model, 'phone_hint', right(coalesce(p.serial_number, p.imei1), 4),
        'note', CASE WHEN w.status = 'falha_ativacao' THEN p.status_note END) ORDER BY w.granted_at DESC)
      FROM referral_rewards w JOIN referrals f ON f.id = w.referral_id LEFT JOIN mdm_phones p ON p.id = w.phone_id WHERE w.store_id = _store_id), '[]'),
    'phones', CASE WHEN _can THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'model', model, 'hint', right(coalesce(serial_number, imei1), 4)) ORDER BY created_at DESC)
      FROM mdm_phones WHERE store_id = _store_id AND enrollment_status IN ('local', 'falha', 'encerrado')), '[]') ELSE '[]' END);
END $$;

-- Pede a ativação para um telefone já cadastrado ou novo. Fica "processando" até o fornecedor confirmar.
CREATE FUNCTION public.referral_activate(_reward_id uuid, _phone_id uuid, _phone jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE w referral_rewards; p mdm_phones; _pid uuid := _phone_id;
BEGIN
  SELECT * INTO w FROM referral_rewards WHERE id = _reward_id;
  IF NOT FOUND OR NOT public.is_store_member(w.store_id) THEN RAISE EXCEPTION 'Licença não encontrada.'; END IF;
  IF NOT public.mdm_can_manage(w.store_id) THEN RAISE EXCEPTION 'Só o proprietário ou quem gerencia a equipe pode ativar a licença.'; END IF;
  PERFORM public.mdm_require(w.store_id, 'mdm_clients');
  PERFORM pg_advisory_xact_lock(hashtextextended('mdm_registry:' || w.store_id::text, 0));
  SELECT * INTO w FROM referral_rewards WHERE id = _reward_id FOR UPDATE;
  IF w.status = 'processando' THEN RAISE EXCEPTION 'Esta licença já está em ativação.'; END IF;
  IF w.status NOT IN ('disponivel', 'falha_ativacao') THEN RAISE EXCEPTION 'Esta licença não está disponível para ativação.'; END IF;
  IF _pid IS NULL THEN
    _pid := public.mdm_phone_write(w.store_id, NULL, jsonb_build_object('model', _phone->>'model', 'serial_number', _phone->>'serial_number', 'imei1', _phone->>'imei1'));
  END IF;
  SELECT * INTO p FROM mdm_phones WHERE id = _pid AND store_id = w.store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Telefone não encontrado nesta loja.'; END IF;
  IF p.enrollment_status IN ('pendente', 'gerenciado') THEN RAISE EXCEPTION 'Este telefone já está no MDM. Escolha outro.'; END IF;
  UPDATE referral_rewards SET status = 'processando', phone_id = p.id, activation_requested_at = now(), activation_requested_by = auth.uid(), updated_at = now() WHERE id = w.id;
  -- Identificador antigo é apagado: a confirmação precisa trazer o atual do fornecedor.
  UPDATE mdm_phones SET enrollment_status = 'pendente', enrollment_requested_at = now(), enrollment_requested_by = auth.uid(), provider_device_id = NULL,
    status_source = NULL, status_updated_at = now(), status_note = NULL, updated_at = now() WHERE id = p.id;
  PERFORM public.mdm_log(w.store_id, 'inscricao_solicitada', 'telefone', p.id, '{}', p.model);
  PERFORM public.referral_log(w.referral_id, w.store_id, NULL, 'ativacao_solicitada');
END $$;

-- ===== Administração =====
CREATE FUNCTION public.admin_referral_config() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin();
  RETURN jsonb_build_object('enabled', (SELECT enabled FROM referral_program WHERE id = 1),
    'rule', (SELECT jsonb_build_object('version', version, 'plan_ids', plan_ids, 'license_months', license_months, 'created_at', created_at)
             FROM referral_rules ORDER BY version DESC LIMIT 1),
    'plans', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'monthly_price', monthly_price, 'active', active) ORDER BY name) FROM plans), '[]'));
END $$;

-- Configuração global do programa: administrador principal, como as demais. Mudar os planos cria uma versão da regra.
CREATE FUNCTION public.admin_referral_save(_enabled boolean, _plan_ids uuid[], _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _r text := btrim(coalesce(_reason, '')); p referral_program; old referral_rules; _ids uuid[]; _v int;
BEGIN
  PERFORM public.require_super_admin();
  IF length(_r) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Informe o motivo (5 a 500 caracteres).'; END IF;
  IF _enabled IS NULL THEN RAISE EXCEPTION 'Informe se o programa está ativo.'; END IF;
  SELECT * INTO p FROM referral_program WHERE id = 1 FOR UPDATE;
  SELECT * INTO old FROM referral_rules ORDER BY version DESC LIMIT 1;
  SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') INTO _ids FROM unnest(_plan_ids) x WHERE x IS NOT NULL;
  IF EXISTS (SELECT 1 FROM unnest(_ids) x WHERE NOT EXISTS (SELECT 1 FROM plans WHERE id = x)) THEN RAISE EXCEPTION 'Plano não encontrado.'; END IF;
  _v := old.version;
  IF _ids IS DISTINCT FROM coalesce(old.plan_ids, '{}') THEN
    INSERT INTO referral_rules (plan_ids, created_by) VALUES (_ids, auth.uid()) RETURNING version INTO _v;
  END IF;
  UPDATE referral_program SET enabled = _enabled, updated_at = now(), updated_by = auth.uid() WHERE id = 1;
  INSERT INTO admin_audit (actor, action, reason, before, after) VALUES (auth.uid(), 'indicacao_config', _r,
    jsonb_build_object('ativo', p.enabled, 'versao', old.version, 'planos', old.plan_ids), jsonb_build_object('ativo', _enabled, 'versao', _v, 'planos', _ids));
END $$;

CREATE FUNCTION public.admin_referrals(_store_id uuid, _from date, _to date, _status text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin();
  PERFORM public.referral_expire();
  RETURN coalesce((SELECT jsonb_agg(x ORDER BY x->>'created_at' DESC) FROM (
    SELECT jsonb_build_object('id', f.id, 'referrer_id', f.referrer_store_id, 'referrer', a.name, 'referred_id', f.referred_store_id, 'referred', coalesce(b.name, f.referred_name),
      'origin', f.origin, 'visited_at', f.visited_at, 'created_at', f.created_at, 'status', f.status, 'issue', f.issue,
      'payment', (SELECT jsonb_build_object('source', q.source, 'provider', q.provider, 'reference', coalesce(q.note, q.external_id), 'amount', q.amount,
                    'status', q.status, 'paid_at', q.paid_at, 'plan', pl.name)
                  FROM platform_payments q LEFT JOIN plans pl ON pl.id = q.plan_id
                  WHERE q.id = w.payment_id OR (w.id IS NULL AND q.store_id = f.referred_store_id) ORDER BY q.created_at LIMIT 1),
      'reward', CASE WHEN w.id IS NOT NULL THEN jsonb_build_object('id', w.id, 'status', w.status, 'before', w.status_before_review, 'review_reason', w.review_reason,
        'rule_version', w.rule_version, 'granted_at', w.granted_at, 'requested_at', w.activation_requested_at, 'activated_at', w.activated_at,
        'expires_at', w.expires_at, 'phone_id', w.phone_id, 'phone', p.model, 'phone_hint', right(coalesce(p.serial_number, p.imei1), 4),
        'provider_device_id', w.provider_device_id) END,
      'events', (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', e.kind, 'detail', e.detail, 'at', e.created_at) ORDER BY e.id DESC), '[]')
                 FROM (SELECT * FROM referral_events WHERE referral_id = f.id ORDER BY id DESC LIMIT 30) e)) AS x
    FROM referrals f JOIN stores a ON a.id = f.referrer_store_id LEFT JOIN stores b ON b.id = f.referred_store_id
      LEFT JOIN referral_rewards w ON w.referral_id = f.id LEFT JOIN mdm_phones p ON p.id = w.phone_id
    WHERE (_store_id IS NULL OR _store_id IN (f.referrer_store_id, f.referred_store_id))
      AND (_from IS NULL OR (f.created_at AT TIME ZONE 'America/Sao_Paulo')::date >= _from)
      AND (_to IS NULL OR (f.created_at AT TIME ZONE 'America/Sao_Paulo')::date <= _to)
      AND (_status IS NULL OR _status = f.status OR _status = w.status
           OR (_status = 'pendencias' AND (f.issue IS NOT NULL OR w.status IN ('processando', 'falha_ativacao', 'em_analise'))))
    ORDER BY f.created_at DESC LIMIT 500) q), '[]');
END $$;

-- Reavalia os pagamentos confirmados da loja indicada com a regra atual. Nunca cria a segunda recompensa.
CREATE FUNCTION public.admin_referral_reprocess(_referral_id uuid, _reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE f referrals; _p uuid; _res text := 'sem_pagamento'; _r text := btrim(coalesce(_reason, ''));
BEGIN
  PERFORM public.require_platform_admin();
  IF length(_r) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Informe o motivo (5 a 500 caracteres).'; END IF;
  SELECT * INTO f FROM referrals WHERE id = _referral_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Indicação não encontrada.'; END IF;
  IF EXISTS (SELECT 1 FROM referral_rewards WHERE referral_id = f.id) THEN _res := 'ja_concedida';
  ELSE
    UPDATE referrals SET status = 'aguardando_pagamento', issue = NULL, updated_at = now() WHERE id = f.id;
    FOR _p IN SELECT id FROM platform_payments WHERE store_id = f.referred_store_id AND status = 'pago' ORDER BY paid_at, created_at LOOP
      _res := public.referral_process_payment(_p);
      EXIT WHEN _res IN ('concedida', 'em_analise', 'ja_concedida', 'mesma_empresa', 'empresa_ja_cadastrada', 'sem_regra');
    END LOOP;
  END IF;
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after) VALUES (f.referrer_store_id, auth.uid(), 'indicacao_reprocessada', _r,
    jsonb_build_object('indicacao', f.id, 'status', f.status, 'pendencia', f.issue), jsonb_build_object('resultado', _res));
  RETURN _res;
END $$;

CREATE FUNCTION public.admin_referral_decide(_reward_id uuid, _approve boolean, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE w referral_rewards; _to text; _r text := btrim(coalesce(_reason, ''));
BEGIN
  PERFORM public.require_platform_admin();
  IF length(_r) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Informe a justificativa (5 a 500 caracteres).'; END IF;
  IF _approve IS NULL THEN RAISE EXCEPTION 'Informe a decisão.'; END IF;
  SELECT * INTO w FROM referral_rewards WHERE id = _reward_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Recompensa não encontrada.'; END IF;
  IF _approve AND w.status <> 'em_analise' THEN RAISE EXCEPTION 'Só recompensas em análise podem ser aprovadas.'; END IF;
  IF w.status = 'revogada' THEN RAISE EXCEPTION 'Esta recompensa já foi revogada.'; END IF;
  _to := CASE WHEN _approve THEN coalesce(w.status_before_review, 'disponivel') ELSE 'revogada' END;
  UPDATE referral_rewards SET status = _to, status_before_review = NULL, updated_at = now() WHERE id = w.id;
  PERFORM public.referral_log(w.referral_id, w.store_id, w.payment_id, CASE WHEN _approve THEN 'recompensa_aprovada' ELSE 'recompensa_revogada' END);
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (w.store_id, auth.uid(), CASE WHEN _approve THEN 'indicacao_recompensa_aprovada' ELSE 'indicacao_recompensa_revogada' END, _r,
    jsonb_build_object('recompensa', w.id, 'status', w.status, 'motivo_analise', w.review_reason), jsonb_build_object('status', _to));
END $$;

-- ===== Execução =====
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND (p.proname LIKE 'referral\_%' OR p.proname LIKE 'admin\_referral%' OR p.proname LIKE 'admin\_platform\_payment%'
             OR p.proname LIKE 'platform\_payment\_%' OR p.proname = 'create_store') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.referral_visit(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_store(text, text), public.referral_overview(uuid), public.referral_licenses(uuid),
  public.referral_activate(uuid, uuid, jsonb), public.admin_referral_config(), public.admin_referral_save(boolean, uuid[], text),
  public.admin_referrals(uuid, date, date, text), public.admin_referral_reprocess(uuid, text), public.admin_referral_decide(uuid, boolean, text),
  public.admin_platform_payment(uuid, text, numeric, date, date, text), public.admin_platform_payment_reverse(uuid, text),
  public.admin_platform_payments(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.platform_payment_apply(text, jsonb) TO service_role;
