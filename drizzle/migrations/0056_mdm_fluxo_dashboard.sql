-- MDM: "Contratar plano" abre o dashboard na hora, e os indicadores das vendas e locações dos clientes.
--
-- 1) Contratação em duas etapas: `mdm_start` cria (ou reaproveita) uma contratação "iniciada" com o plano escolhido
--    — uma por loja, pelo índice parcial já existente; clicar de novo não duplica e trocar de plano enquanto
--    "iniciada" só atualiza o retrato. Termos, contato e pagamento continuam em `mdm_subscribe` ("Concluir
--    contratação"), que converte a iniciada. "iniciada" não é pagamento nem ativação.
-- 2) Condições comerciais no vínculo (valor, entrada, parcelas, 1º vencimento) — informativas; o financeiro de
--    venda parcelada vem da venda e do crediário já existentes (sem cobrança duplicada).
-- 3) `mdm_finance`: Recebido / A receber / Em atraso / Total vendido das vendas ligadas a vínculos do MDM,
--    só para quem tem `view_finance`. Locação ainda não tem cobrança no Gestão e não entra nos valores.

-- 1) Contratação iniciada -------------------------------------------------------------------------------------------
ALTER TABLE public.mdm_subscriptions ALTER COLUMN terms_version DROP NOT NULL;
ALTER TABLE public.mdm_subscriptions ALTER COLUMN terms_accepted_at DROP NOT NULL;
ALTER TABLE public.mdm_subscriptions ALTER COLUMN terms_accepted_by DROP NOT NULL;
ALTER TABLE public.mdm_subscriptions ADD COLUMN IF NOT EXISTS conclude_token text;
ALTER TABLE public.mdm_subscriptions DROP CONSTRAINT IF EXISTS mdm_subscriptions_status_check;
ALTER TABLE public.mdm_subscriptions ADD CONSTRAINT mdm_subscriptions_status_check CHECK (status IN ('iniciada',
  'solicitada', 'aguardando_pagamento', 'aguardando_ativacao', 'ativa', 'cancelamento_solicitado', 'cancelada', 'recusada'));
ALTER TABLE public.mdm_subscriptions ADD CONSTRAINT mdm_subscriptions_terms_check
  CHECK (status IN ('iniciada', 'cancelada') OR (terms_version IS NOT NULL AND terms_accepted_at IS NOT NULL AND terms_accepted_by IS NOT NULL));

CREATE OR REPLACE FUNCTION public.mdm_start(_store_id uuid, _plan_id uuid, _client_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_plans; sub mdm_subscriptions;
BEGIN
  IF NOT public.mdm_can_manage(_store_id) THEN
    RAISE EXCEPTION 'Só o proprietário ou quem gerencia a equipe pode contratar o MDM.'; END IF;
  IF coalesce(length(_client_token), 0) NOT BETWEEN 16 AND 100 THEN RAISE EXCEPTION 'Identificador inválido.'; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  SELECT * INTO sub FROM mdm_subscriptions WHERE store_id = _store_id AND client_token = _client_token;
  IF FOUND THEN RETURN jsonb_build_object('id', sub.id, 'status', sub.status, 'replayed', true); END IF;
  SELECT * INTO p FROM mdm_plans WHERE id = _plan_id;
  IF NOT FOUND OR NOT p.active OR p.is_custom OR p.device_limit IS NULL OR p.monthly_price IS NULL THEN
    RAISE EXCEPTION 'Plano indisponível.'; END IF;
  sub := public.mdm_open_subscription(_store_id);
  IF sub.id IS NOT NULL THEN
    -- Já existe contratação: nunca cria outra. Enquanto "iniciada", o plano escolhido pode ser trocado.
    IF sub.status = 'iniciada' AND sub.plan_id IS DISTINCT FROM p.id THEN
      UPDATE mdm_subscriptions SET plan_id = p.id, plan_name = p.name, device_limit = p.device_limit,
        monthly_price = p.monthly_price, updated_at = now() WHERE id = sub.id RETURNING * INTO sub;
      INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
      VALUES (_store_id, auth.uid(), 'mdm_plano_escolhido', NULL, NULL,
        jsonb_build_object('subscription', sub.id, 'plano', p.name, 'limite', p.device_limit, 'valor', p.monthly_price));
    END IF;
    RETURN jsonb_build_object('id', sub.id, 'status', sub.status, 'replayed', true,
      'plan_changed', sub.status = 'iniciada' AND sub.plan_id = p.id);
  END IF;
  INSERT INTO mdm_subscriptions (store_id, plan_id, plan_name, device_limit, monthly_price, status, payment_mode,
    payment_status, requested_by, client_token)
  VALUES (_store_id, p.id, p.name, p.device_limit, p.monthly_price, 'iniciada', 'manual', 'a_combinar', auth.uid(), _client_token)
  RETURNING * INTO sub;
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (_store_id, auth.uid(), 'mdm_contratacao_iniciada', NULL, NULL,
    jsonb_build_object('subscription', sub.id, 'plano', p.name, 'limite', p.device_limit, 'valor', p.monthly_price));
  RETURN jsonb_build_object('id', sub.id, 'status', sub.status, 'replayed', false);
END $$;

-- Desistir de uma contratação que ainda não foi concluída (nada foi pago nem aceito).
CREATE OR REPLACE FUNCTION public.mdm_abandon_draft(_store_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE sub mdm_subscriptions;
BEGIN
  IF NOT public.mdm_can_manage(_store_id) THEN RAISE EXCEPTION 'Sem permissão.'; END IF;
  SELECT * INTO sub FROM mdm_subscriptions WHERE store_id = _store_id AND status = 'iniciada' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Não há contratação iniciada para desistir.'; END IF;
  UPDATE mdm_subscriptions SET status = 'cancelada', canceled_at = now(), status_note = 'Contratação não concluída (desistência da loja).',
    updated_at = now() WHERE id = sub.id;
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (_store_id, auth.uid(), 'mdm_contratacao_desistencia', NULL, jsonb_build_object('subscription', sub.id), NULL);
END $$;

-- Concluir: aceita termos e contato; converte a "iniciada" (ou cria, se não houver). Idempotente pelos tokens.
CREATE OR REPLACE FUNCTION public.mdm_subscribe(_store_id uuid, _plan_id uuid, _terms_version text, _contact jsonb,
                                                _client_token text, _payment_mode text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_plans; s mdm_settings; sub mdm_subscriptions; open mdm_subscriptions; _c jsonb;
BEGIN
  IF NOT public.mdm_can_manage(_store_id) THEN
    RAISE EXCEPTION 'Só o proprietário ou quem gerencia a equipe pode contratar o MDM.'; END IF;
  IF coalesce(length(_client_token), 0) NOT BETWEEN 16 AND 100 THEN RAISE EXCEPTION 'Identificador inválido.'; END IF;
  IF _payment_mode NOT IN ('manual', 'provedor') THEN RAISE EXCEPTION 'Forma de pagamento inválida.'; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  SELECT * INTO sub FROM mdm_subscriptions WHERE store_id = _store_id
    AND (client_token = _client_token OR conclude_token = _client_token);
  IF FOUND AND sub.status <> 'iniciada' THEN RETURN jsonb_build_object('id', sub.id, 'status', sub.status, 'replayed', true); END IF;
  open := public.mdm_open_subscription(_store_id);
  IF open.id IS NOT NULL AND open.status <> 'iniciada' THEN
    RAISE EXCEPTION 'Esta loja já tem uma contratação de MDM em andamento.'; END IF;

  SELECT * INTO s FROM mdm_settings WHERE id = 1;
  IF coalesce(btrim(s.terms_text), '') = '' OR coalesce(btrim(s.terms_version), '') = '' THEN
    RAISE EXCEPTION 'Os termos do serviço ainda não foram publicados.'; END IF;
  IF _terms_version IS DISTINCT FROM s.terms_version THEN
    RAISE EXCEPTION 'Os termos foram atualizados. Leia a versão atual e aceite novamente.'; END IF;
  SELECT * INTO p FROM mdm_plans WHERE id = coalesce(_plan_id, open.plan_id);
  IF NOT FOUND OR NOT p.active THEN RAISE EXCEPTION 'Plano indisponível. Escolha outro em "Ver planos".'; END IF;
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

  IF open.id IS NOT NULL THEN
    UPDATE mdm_subscriptions SET plan_id = p.id, plan_name = p.name, device_limit = p.device_limit, monthly_price = p.monthly_price,
      status = CASE WHEN _payment_mode = 'provedor' THEN 'aguardando_pagamento' ELSE 'solicitada' END, payment_mode = _payment_mode,
      payment_status = CASE WHEN _payment_mode = 'provedor' THEN 'pendente' ELSE 'a_combinar' END, payment_updated_at = now(),
      terms_version = s.terms_version, terms_accepted_at = now(), terms_accepted_by = auth.uid(), contact = _c,
      conclude_token = _client_token, updated_at = now()
    WHERE id = open.id RETURNING * INTO sub;
  ELSE
    INSERT INTO mdm_subscriptions (store_id, plan_id, plan_name, device_limit, monthly_price, status, payment_mode,
      payment_status, payment_updated_at, terms_version, terms_accepted_at, terms_accepted_by, requested_by, contact, client_token, conclude_token)
    VALUES (_store_id, p.id, p.name, p.device_limit, p.monthly_price,
      CASE WHEN _payment_mode = 'provedor' THEN 'aguardando_pagamento' ELSE 'solicitada' END, _payment_mode,
      CASE WHEN _payment_mode = 'provedor' THEN 'pendente' ELSE 'a_combinar' END, now(),
      s.terms_version, now(), auth.uid(), auth.uid(), _c, _client_token, _client_token)
    RETURNING * INTO sub;
  END IF;
  INSERT INTO mdm_requests (store_id, subscription_id, kind, to_plan_id, to_plan_name, to_limit, to_price, created_by)
  VALUES (_store_id, sub.id, 'contratacao', p.id, p.name, p.device_limit, p.monthly_price, auth.uid());
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (_store_id, auth.uid(), 'mdm_contratacao_solicitada', NULL, NULL,
    jsonb_build_object('subscription', sub.id, 'plano', p.name, 'limite', p.device_limit, 'valor', p.monthly_price,
                       'termos', s.terms_version, 'pagamento', _payment_mode));
  RETURN jsonb_build_object('id', sub.id, 'status', sub.status, 'replayed', false);
END $$;

-- 2) Condições comerciais do vínculo ---------------------------------------------------------------------------------
ALTER TABLE public.mdm_contracts
  ADD COLUMN IF NOT EXISTS amount numeric(12,2) CHECK (amount IS NULL OR amount >= 0),
  ADD COLUMN IF NOT EXISTS down_payment numeric(12,2) CHECK (down_payment IS NULL OR down_payment >= 0),
  ADD COLUMN IF NOT EXISTS installments int CHECK (installments IS NULL OR installments BETWEEN 1 AND 120),
  ADD COLUMN IF NOT EXISTS installment_value numeric(12,2) CHECK (installment_value IS NULL OR installment_value >= 0),
  ADD COLUMN IF NOT EXISTS first_due_date date;

CREATE OR REPLACE FUNCTION public.mdm_money(_d jsonb, _k text) RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v numeric;
BEGIN
  IF coalesce(btrim(_d->>_k), '') = '' THEN RETURN NULL; END IF;
  v := (_d->>_k)::numeric(12,2);
  IF v < 0 THEN RAISE EXCEPTION 'Valor negativo.'; END IF;
  RETURN v;
EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'Valor inválido.';
END $$;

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
  IF (public.mdm_open_subscription(_store_id)).id IS NULL THEN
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

-- Ligar um vínculo a uma venda do Gestão (reaproveita o financeiro da venda e do crediário; não cria cobrança).
CREATE OR REPLACE FUNCTION public.mdm_link_sale(_contract_id uuid, _sale_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE k mdm_contracts;
BEGIN
  SELECT * INTO k FROM mdm_contracts WHERE id = _contract_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vínculo não encontrado.'; END IF;
  PERFORM public.mdm_require(k.store_id, 'mdm_clients');
  IF k.status <> 'ativo' THEN RAISE EXCEPTION 'Vínculo encerrado.'; END IF;
  IF _sale_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sales WHERE id = _sale_id AND store_id = k.store_id AND client_id = k.client_id) THEN
    RAISE EXCEPTION 'A venda escolhida não é deste cliente nesta loja.'; END IF;
  UPDATE mdm_contracts SET sale_id = _sale_id WHERE id = k.id;
  PERFORM public.mdm_log(k.store_id, 'vinculo_venda', 'vinculo', k.id, ARRAY['sale_id'], NULL);
END $$;

CREATE OR REPLACE FUNCTION public.mdm_guarantors_list(_store_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.mdm_require(_store_id, 'view');
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'cpf_masked', public.mdm_mask_cpf(g.cpf),
      'whatsapp', g.whatsapp, 'created_at', g.created_at, 'anonymized', g.anonymized_at IS NOT NULL,
      'contracts', (SELECT count(*) FROM mdm_contracts k WHERE k.guarantor_id = g.id),
      'active', (SELECT count(*) FROM mdm_contracts k WHERE k.guarantor_id = g.id AND k.status = 'ativo'),
      'clients', (SELECT jsonb_agg(DISTINCT jsonb_build_object('id', c.id, 'name', c.name)) FROM mdm_contracts k
        JOIN clients c ON c.id = k.client_id WHERE k.guarantor_id = g.id))
    ORDER BY g.name) FROM mdm_guarantors g WHERE g.store_id = _store_id), '[]');
END $$;

-- 3) Indicadores das vendas/locações dos clientes ligadas ao MDM ------------------------------------------------------
-- Recebido: entradas pagas (inclui entrada e parcelas; estornadas ficam fora) − devoluções pagas, no período.
-- A receber: saldo (valor − pago) das parcelas abertas/parciais com vencimento de hoje em diante.
-- Em atraso: saldo das parcelas abertas/parciais vencidas. Total vendido: vendas concluídas no período.
CREATE OR REPLACE FUNCTION public.mdm_finance(_store_id uuid, _from date, _to date, _modality text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date; r jsonb;
BEGIN
  PERFORM public.mdm_require(_store_id, 'view');
  IF NOT public.has_store_permission(_store_id, 'view_finance') THEN RETURN jsonb_build_object('allowed', false); END IF;
  IF _from IS NULL OR _to IS NULL OR _from > _to THEN RAISE EXCEPTION 'Período inválido.'; END IF;
  WITH k AS (
    SELECT DISTINCT ON (sale_id) sale_id, client_id, phone_id, modality, id AS link_id FROM mdm_contracts
    WHERE store_id = _store_id AND sale_id IS NOT NULL AND (_modality IS NULL OR modality = _modality)
    ORDER BY sale_id, (status = 'ativo') DESC, created_at DESC),
  inst AS (
    SELECT ci.id, ci.number, ci.due_date, ci.amount, ci.paid_amount, ci.status, cc.id AS credit_id, cc.sale_id,
      k.client_id, k.phone_id, k.link_id, (ci.amount - ci.paid_amount) AS open
    FROM credit_installments ci JOIN credit_contracts cc ON cc.id = ci.contract_id AND cc.status = 'ativo'
    JOIN sales sa ON sa.id = cc.sale_id AND sa.status = 'concluida' JOIN k ON k.sale_id = cc.sale_id
    WHERE ci.store_id = _store_id AND ci.status IN ('aberto', 'parcial'))
  SELECT jsonb_build_object('allowed', true, 'today', _today,
    'received', coalesce((SELECT sum(CASE WHEN fe.kind = 'entrada' THEN fe.amount ELSE -fe.amount END) FROM financial_entries fe
      WHERE fe.store_id = _store_id AND fe.sale_id IN (SELECT sale_id FROM k) AND fe.status = 'pago'
        AND fe.paid_at BETWEEN _from AND _to AND fe.reversal_of IS NULL
        AND (fe.kind = 'entrada' OR (fe.kind = 'saida' AND fe.is_refund))), 0),
    'receivable', coalesce((SELECT sum(open) FROM inst WHERE due_date >= _today), 0),
    'overdue', coalesce((SELECT sum(open) FROM inst WHERE due_date < _today), 0),
    'sold', coalesce((SELECT sum(sa.total) FROM sales sa WHERE sa.id IN (SELECT sale_id FROM k) AND sa.status = 'concluida'
      AND (sa.created_at AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN _from AND _to), 0),
    'installments', coalesce((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'number', i.number, 'due_date', i.due_date,
        'amount', i.amount, 'paid', i.paid_amount, 'open', i.open, 'status', i.status, 'credit_id', i.credit_id, 'sale_id', i.sale_id,
        'client_id', i.client_id, 'client_name', c.name, 'client_whatsapp', c.whatsapp, 'phone_id', i.phone_id,
        'phone_model', p.model, 'link_id', i.link_id) ORDER BY i.due_date, i.number)
      FROM inst i JOIN clients c ON c.id = i.client_id JOIN mdm_phones p ON p.id = i.phone_id), '[]'),
    'sales', coalesce((SELECT jsonb_agg(jsonb_build_object('id', sa.id, 'receipt_number', sa.receipt_number, 'total', sa.total,
        'amount_received', sa.amount_received, 'status', sa.status, 'created_at', sa.created_at, 'client_name', c.name,
        'phone_model', p.model, 'modality', k.modality, 'credit_id', cc.id, 'credit_status', cc.status,
        'credit_open', (SELECT sum(amount - paid_amount) FROM credit_installments WHERE contract_id = cc.id AND status IN ('aberto', 'parcial')))
      ORDER BY sa.created_at DESC)
      FROM k JOIN sales sa ON sa.id = k.sale_id JOIN clients c ON c.id = k.client_id JOIN mdm_phones p ON p.id = k.phone_id
      LEFT JOIN credit_contracts cc ON cc.sale_id = sa.id), '[]'),
    'rentals_without_billing', (SELECT count(*) FROM mdm_contracts WHERE store_id = _store_id AND status = 'ativo'
      AND modality = 'locacao' AND sale_id IS NULL AND (_modality IS NULL OR _modality = 'locacao')),
    'links_without_sale', (SELECT count(*) FROM mdm_contracts WHERE store_id = _store_id AND status = 'ativo'
      AND modality = 'venda_parcelada' AND sale_id IS NULL AND (_modality IS NULL OR _modality = 'venda_parcelada')))
  INTO r;
  RETURN r;
END $$;

REVOKE ALL ON FUNCTION public.mdm_start(uuid, uuid, text), public.mdm_abandon_draft(uuid),
  public.mdm_subscribe(uuid, uuid, text, jsonb, text, text), public.mdm_save_registration(uuid, text, jsonb),
  public.mdm_link_sale(uuid, uuid), public.mdm_guarantors_list(uuid), public.mdm_finance(uuid, date, date, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdm_start(uuid, uuid, text), public.mdm_abandon_draft(uuid),
  public.mdm_subscribe(uuid, uuid, text, jsonb, text, text), public.mdm_save_registration(uuid, text, jsonb),
  public.mdm_link_sale(uuid, uuid), public.mdm_guarantors_list(uuid), public.mdm_finance(uuid, date, date, text)
  TO authenticated;
