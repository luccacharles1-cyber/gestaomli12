-- MDM: acesso de cortesia do proprietário da plataforma (sem plano, checkout ou pagamento).
--   * O benefício é por usuário (ID estável do auth), concedido só por SQL de backend em mdm_complimentary_users
--     (sem políticas: ninguém lê nem grava pelo cliente). Nenhum e-mail fica no código.
--   * Vale apenas nas lojas em que esse usuário é PROPRIETÁRIO ativo (is_store_owner, com store_access_ok) e só
--     enquanto o e-mail da conta continuar confirmado e igual ao registrado na concessão. Não abre outras lojas:
--     todas as leituras continuam pelas RLS/RPCs existentes.
--   * Não cria assinatura, fatura ou pagamento, e não ativa nada no fornecedor: a inscrição pedida fica "pendente"
--     até o fornecedor ou o administrador confirmar, como no fluxo pago (sem limite de vagas de plano).
--   * Os demais usuários seguem exatamente o fluxo de planos, contratação e pagamento.

CREATE TABLE public.mdm_complimentary_users (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  note text,
  granted_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mdm_complimentary_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mdm_complimentary_users FROM anon, authenticated;

-- Configuração técnica da loja em cortesia (organização no fornecedor de MDM), preenchida no próprio dashboard.
CREATE TABLE public.mdm_store_technical (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  provider_org_id text CHECK (provider_org_id IS NULL OR length(provider_org_id) BETWEEN 1 AND 200),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mdm_store_technical ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mdm_store_technical FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.mdm_is_complimentary(_store_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT auth.uid() IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.mdm_complimentary_users c JOIN auth.users u ON u.id = c.user_id
                 WHERE c.user_id = auth.uid() AND u.email_confirmed_at IS NOT NULL AND lower(u.email) = lower(c.email))
     AND public.is_store_owner(_store_id)
$$;
REVOKE ALL ON FUNCTION public.mdm_is_complimentary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mdm_is_complimentary(uuid) TO authenticated;

-- O que a tela precisa saber: cortesia sim/não e a configuração técnica (só para quem tem a cortesia).
CREATE OR REPLACE FUNCTION public.mdm_access(_store_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE t mdm_store_technical;
BEGIN
  IF NOT public.mdm_is_complimentary(_store_id) THEN RETURN jsonb_build_object('complimentary', false); END IF;
  SELECT * INTO t FROM mdm_store_technical WHERE store_id = _store_id;
  RETURN jsonb_build_object('complimentary', true, 'provider_org_id', t.provider_org_id, 'technical_updated_at', t.updated_at);
END $$;
REVOKE ALL ON FUNCTION public.mdm_access(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mdm_access(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.mdm_set_technical(_store_id uuid, _provider_org_id text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _v text := nullif(btrim(coalesce(_provider_org_id, '')), '');
BEGIN
  IF NOT public.mdm_is_complimentary(_store_id) THEN RAISE EXCEPTION 'Sem permissão para alterar a configuração técnica.'; END IF;
  IF _v IS NOT NULL AND length(_v) > 200 THEN RAISE EXCEPTION 'Identificador muito longo.'; END IF;
  INSERT INTO mdm_store_technical (store_id, provider_org_id, updated_by, updated_at) VALUES (_store_id, _v, auth.uid(), now())
  ON CONFLICT (store_id) DO UPDATE SET provider_org_id = EXCLUDED.provider_org_id, updated_by = EXCLUDED.updated_by, updated_at = now();
  PERFORM public.mdm_log(_store_id, 'configuracao_tecnica', 'loja', _store_id, ARRAY['provider_org_id'], NULL);
END $$;
REVOKE ALL ON FUNCTION public.mdm_set_technical(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mdm_set_technical(uuid, text) TO authenticated;

-- Cadastro: exige contratação aberta OU cortesia do proprietário. (Corpo igual ao de 0056, só muda essa condição.)
CREATE OR REPLACE FUNCTION public.mdm_save_registration(_store_id uuid, _client_token text, _payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE k mdm_contracts; _client uuid; _guar uuid; _phone uuid; _sale uuid; _ct jsonb := coalesce(_payload->'contract', '{}');
  _mod text := _ct->>'modality'; _cid uuid; _delivered date; _first date; _n int;
BEGIN
  PERFORM public.mdm_require(_store_id, 'mdm_clients');
  IF coalesce(btrim(_client_token), '') = '' OR length(_client_token) > 100 THEN RAISE EXCEPTION 'Token inválido.'; END IF;
  SELECT * INTO k FROM mdm_contracts WHERE store_id = _store_id AND client_token = _client_token;
  IF FOUND THEN
    RETURN jsonb_build_object('contract_id', k.id, 'client_id', k.client_id, 'phone_id', k.phone_id,
      'guarantor_id', k.guarantor_id, 'replayed', true);
  END IF;
  IF (public.mdm_open_subscription(_store_id)).id IS NULL AND NOT public.mdm_is_complimentary(_store_id) THEN
    RAISE EXCEPTION 'A loja não tem contratação de MDM.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mdm_registry:' || _store_id::text, 0));

  IF _mod IS NULL OR _mod NOT IN ('locacao', 'venda_parcelada', 'outra') THEN RAISE EXCEPTION 'Escolha a modalidade.'; END IF;
  IF _mod = 'outra' AND public.mdm_txt(_ct, 'modality_note', 200) IS NULL THEN RAISE EXCEPTION 'Descreva a modalidade.'; END IF;
  BEGIN
    _delivered := nullif(_ct->>'delivered_on', '')::date;
    _first := nullif(_ct->>'first_due_date', '')::date;
    _n := nullif(_ct->>'installments', '')::int;
  EXCEPTION WHEN others THEN RAISE EXCEPTION 'Data ou quantidade de parcelas inválida.'; END;
  IF _n IS NOT NULL AND _n NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'Quantidade de parcelas inválida (1 a 120).'; END IF;

  _cid := nullif(_payload->'client'->>'id', '')::uuid;
  IF _cid IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM clients WHERE id = _cid AND store_id = _store_id) THEN
      RAISE EXCEPTION 'Cliente não encontrado nesta loja.'; END IF;
    _client := _cid;
  ELSE
    _client := public.mdm_client_write(_store_id, NULL, coalesce(_payload->'client', '{}'));
  END IF;

  IF _payload->'guarantor' IS NOT NULL AND jsonb_typeof(_payload->'guarantor') = 'object' THEN
    IF nullif(_payload->'guarantor'->>'id', '') IS NOT NULL THEN
      SELECT id INTO _guar FROM mdm_guarantors WHERE id = (_payload->'guarantor'->>'id')::uuid AND store_id = _store_id
        AND anonymized_at IS NULL;
      IF _guar IS NULL THEN RAISE EXCEPTION 'Fiador não encontrado nesta loja.'; END IF;
    ELSE
      _guar := public.mdm_guarantor_write(_store_id, NULL, _payload->'guarantor');
    END IF;
  END IF;

  IF nullif(_payload->'phone'->>'id', '') IS NOT NULL THEN
    SELECT id INTO _phone FROM mdm_phones WHERE id = (_payload->'phone'->>'id')::uuid AND store_id = _store_id;
    IF _phone IS NULL THEN RAISE EXCEPTION 'Telefone não encontrado nesta loja.'; END IF;
  ELSE
    _phone := public.mdm_phone_write(_store_id, NULL, coalesce(_payload->'phone', '{}'));
  END IF;

  _sale := nullif(_ct->>'sale_id', '')::uuid;
  IF _sale IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sales WHERE id = _sale AND store_id = _store_id AND client_id = _client) THEN
    RAISE EXCEPTION 'A venda escolhida não é deste cliente nesta loja.'; END IF;

  BEGIN
    INSERT INTO mdm_contracts (store_id, client_id, phone_id, guarantor_id, guarantor_relation, modality, modality_note,
      delivered_on, reference, sale_id, notes, client_token, created_by, amount, down_payment, installments,
      installment_value, first_due_date)
    VALUES (_store_id, _client, _phone, _guar, CASE WHEN _guar IS NOT NULL THEN public.mdm_txt(_payload, 'guarantor_relation', 60) END,
      _mod, public.mdm_txt(_ct, 'modality_note', 200), _delivered, public.mdm_txt(_ct, 'reference', 100), _sale,
      public.mdm_txt(_ct, 'notes', 2000), _client_token, auth.uid(), public.mdm_money(_ct, 'amount'),
      public.mdm_money(_ct, 'down_payment'), _n, public.mdm_money(_ct, 'installment_value'), _first)
    RETURNING * INTO k;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Este telefone já tem um vínculo ativo. Encerre o vínculo atual antes de vincular outro cliente.';
  END;
  PERFORM public.mdm_log(_store_id, 'vinculo_criado', 'vinculo', k.id, '{}', _mod);
  RETURN jsonb_build_object('contract_id', k.id, 'client_id', _client, 'phone_id', _phone, 'guarantor_id', _guar, 'replayed', false);
END $$;


-- Inscrição: com assinatura ativa, confere vagas do plano; em cortesia (sem assinatura ativa), só pede ao fornecedor.
CREATE OR REPLACE FUNCTION public.mdm_phone_request_enroll(_phone_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_phones; sub mdm_subscriptions; _used int; _free boolean;
BEGIN
  SELECT * INTO p FROM mdm_phones WHERE id = _phone_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Telefone não encontrado.'; END IF;
  PERFORM public.mdm_require(p.store_id, 'mdm_clients');
  SELECT * INTO sub FROM mdm_subscriptions WHERE store_id = p.store_id AND status NOT IN ('cancelada', 'recusada') FOR UPDATE;
  _free := (sub.id IS NULL OR sub.status <> 'ativa') AND public.mdm_is_complimentary(p.store_id);
  IF NOT _free AND (sub.id IS NULL OR sub.status <> 'ativa') THEN RAISE EXCEPTION 'A inscrição só pode ser pedida com o MDM ativo.'; END IF;
  SELECT * INTO p FROM mdm_phones WHERE id = _phone_id FOR UPDATE;
  IF p.enrollment_status IN ('pendente', 'gerenciado') THEN RAISE EXCEPTION 'Este telefone já ocupa uma vaga do plano.'; END IF;
  IF NOT _free THEN
    _used := greatest(public.mdm_slots_used(p.store_id), coalesce(sub.devices_enrolled, 0));
    IF _used >= sub.device_limit THEN
      RAISE EXCEPTION 'Sem vagas: % de % telefones em uso. Aumente o plano para inscrever mais.', _used, sub.device_limit; END IF;
  END IF;
  UPDATE mdm_phones SET enrollment_status = 'pendente', enrollment_requested_at = now(), enrollment_requested_by = auth.uid(),
    status_source = NULL, status_updated_at = now(), status_note = NULL, updated_at = now() WHERE id = p.id;
  PERFORM public.mdm_log(p.store_id, 'inscricao_solicitada', 'telefone', p.id, '{}', p.model);
END $$;
