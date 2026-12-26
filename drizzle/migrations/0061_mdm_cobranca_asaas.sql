-- MDM: cobrança por Pix na conta Asaas da própria loja, mensagem de cobrança e prazo para SUGERIR bloqueio.
-- A chave da API fica cifrada em asaas_credentials (sem políticas: só o servidor lê). Baixa só por asaas_payment_apply
-- (service_role), idempotente por evento e por cobrança. Nada aqui envia comando a aparelhos.

CREATE TABLE public.mdm_billing_settings (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  message_template text CHECK (length(message_template) BETWEEN 1 AND 1000),
  block_suggest_days int NOT NULL DEFAULT 2 CHECK (block_suggest_days BETWEEN 1 AND 60),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
CREATE TABLE public.asaas_connections (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('producao', 'sandbox')),
  key_last4 text NOT NULL,
  holder text,
  account_id uuid NOT NULL REFERENCES public.financial_accounts(id), -- conta do Financeiro que recebe a baixa
  reminders boolean NOT NULL DEFAULT false,                          -- avisos do próprio Asaas ao cliente
  active boolean NOT NULL DEFAULT false,
  tested_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.asaas_credentials (
  store_id uuid PRIMARY KEY REFERENCES public.asaas_connections(store_id) ON DELETE CASCADE,
  api_key_enc text NOT NULL,
  webhook_token_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.asaas_customers (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  environment text NOT NULL,
  key_last4 text NOT NULL,            -- trocar de conta Asaas não reaproveita o cliente da conta antiga
  asaas_id text NOT NULL,
  reminders boolean NOT NULL,
  PRIMARY KEY (store_id, client_id, environment, key_last4)
);
CREATE TABLE public.asaas_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),   -- externalReference no Asaas
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  installment_id uuid NOT NULL REFERENCES public.credit_installments(id),
  environment text NOT NULL CHECK (environment IN ('producao', 'sandbox')),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'criando' CHECK (status IN ('criando', 'pendente', 'pago', 'revisar', 'cancelada', 'estornada')),
  asaas_payment_id text UNIQUE,
  invoice_url text,
  pix_payload text,
  entry_id uuid REFERENCES public.financial_entries(id),
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Uma cobrança aberta por parcela: dois cliques ou duas pessoas nunca geram dois Pix.
CREATE UNIQUE INDEX asaas_charges_one_open ON public.asaas_charges (installment_id) WHERE status IN ('criando', 'pendente');
CREATE INDEX asaas_charges_store ON public.asaas_charges (store_id, created_at DESC);
CREATE TABLE public.asaas_events (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  type text NOT NULL,
  asaas_payment_id text,
  result text,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, event_id)
);

ALTER TABLE public.mdm_billing_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.asaas_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.asaas_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.asaas_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.asaas_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.asaas_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mdm_billing_settings, public.asaas_connections, public.asaas_credentials, public.asaas_customers, public.asaas_charges, public.asaas_events FROM anon, authenticated;
GRANT ALL ON public.mdm_billing_settings, public.asaas_connections, public.asaas_credentials, public.asaas_customers, public.asaas_charges, public.asaas_events TO service_role;
GRANT SELECT ON public.mdm_billing_settings, public.asaas_connections, public.asaas_charges TO authenticated;
CREATE POLICY "members read billing settings" ON public.mdm_billing_settings FOR SELECT TO authenticated USING (public.is_store_member(store_id));
CREATE POLICY "members read asaas connection" ON public.asaas_connections FOR SELECT TO authenticated USING (public.is_store_member(store_id));
CREATE POLICY "finance viewers read asaas charges" ON public.asaas_charges FOR SELECT TO authenticated USING (public.has_store_permission(store_id, 'view_finance'));

CREATE FUNCTION public.mdm_billing_settings_save(_store_id uuid, _template text, _days int) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.has_store_permission(_store_id, 'manage_team') THEN RAISE EXCEPTION 'Sem permissão para mudar as regras de cobrança.'; END IF;
  IF length(btrim(coalesce(_template, ''))) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Escreva a mensagem (até 1000 caracteres).'; END IF;
  IF _days IS NULL OR _days NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'O prazo deve ficar entre 1 e 60 dias.'; END IF;
  INSERT INTO mdm_billing_settings (store_id, message_template, block_suggest_days, updated_by) VALUES (_store_id, btrim(_template), _days, auth.uid())
  ON CONFLICT (store_id) DO UPDATE SET message_template = excluded.message_template, block_suggest_days = excluded.block_suggest_days, updated_by = excluded.updated_by, updated_at = now();
END $$;

-- Aplica um aviso do Asaas. Pix recebido quita SÓ a parcela da cobrança. Se a parcela já foi paga por fora, o contrato
-- não está ativo ou o valor não bate, nada é lançado: a cobrança vai para "revisar". Sandbox nunca mexe no Financeiro.
CREATE FUNCTION public.asaas_payment_apply(_store_id uuid, _event_id text, _type text, _payment_id text, _value numeric, _paid_on date) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c asaas_charges; i credit_installments; k credit_contracts; s sales; acc uuid; e uuid; res text; why text;
  d date := coalesce(_paid_on, (now() AT TIME ZONE 'America/Sao_Paulo')::date);
BEGIN
  INSERT INTO asaas_events (store_id, event_id, type, asaas_payment_id) VALUES (_store_id, _event_id, _type, _payment_id) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicado'; END IF;
  -- Mesma ordem de travas de receive_installments (contrato antes da parcela).
  SELECT cc.* INTO k FROM asaas_charges a JOIN credit_installments ci ON ci.id = a.installment_id JOIN credit_contracts cc ON cc.id = ci.contract_id
    WHERE a.store_id = _store_id AND a.asaas_payment_id = _payment_id FOR UPDATE OF cc;
  SELECT * INTO c FROM asaas_charges WHERE store_id = _store_id AND asaas_payment_id = _payment_id FOR UPDATE;
  IF NOT FOUND THEN res := 'ignorado';
  ELSIF _type = 'PAYMENT_RECEIVED' THEN
    IF c.status IN ('pago', 'revisar', 'estornada') THEN res := 'ja_aplicado';
    ELSIF c.environment = 'sandbox' THEN
      UPDATE asaas_charges SET status = 'pago', note = 'Teste (sandbox): nada foi lançado no Financeiro.', updated_at = now() WHERE id = c.id;
      res := 'teste';
    ELSE
      SELECT * INTO i FROM credit_installments WHERE id = c.installment_id FOR UPDATE;
      SELECT * INTO s FROM sales WHERE id = k.sale_id;
      SELECT x.account_id INTO acc FROM asaas_connections x JOIN financial_accounts f ON f.id = x.account_id AND f.store_id = _store_id AND f.active WHERE x.store_id = _store_id;
      why := CASE
        WHEN acc IS NULL THEN 'A conta de destino do Financeiro não está disponível.'
        WHEN s.status <> 'concluida' OR k.status <> 'ativo' THEN 'O crediário não está mais ativo.'
        WHEN i.status NOT IN ('aberto', 'parcial') THEN 'A parcela já estava paga.'
        WHEN _value IS DISTINCT FROM c.amount THEN 'O valor pago é diferente da cobrança.'
        WHEN _value > i.amount - i.paid_amount THEN 'O valor pago é maior que o saldo da parcela.' END;
      IF why IS NOT NULL THEN
        UPDATE asaas_charges SET status = 'revisar', note = 'Pix recebido no Asaas, sem baixa automática. ' || why, updated_at = now() WHERE id = c.id;
        res := 'revisar';
      ELSE
        INSERT INTO financial_entries (store_id, account_id, kind, amount, paid_amount, description, method, status, due_date, competence_date, paid_at, sale_id, client_id, contract_id, client_token)
        VALUES (_store_id, acc, 'entrada', _value, _value, 'Pix Asaas — venda nº ' || coalesce(s.receipt_number::text, '—') || ' · parcela ' || i.number,
          'pix', 'pago', d, d, d, k.sale_id, k.client_id, k.id, 'asaas:' || _payment_id) RETURNING id INTO e;
        UPDATE credit_installments SET paid_amount = paid_amount + _value,
          status = CASE WHEN paid_amount + _value >= amount THEN 'pago' ELSE 'parcial' END,
          paid_at = CASE WHEN paid_amount + _value >= amount THEN d ELSE paid_at END WHERE id = i.id;
        IF NOT EXISTS (SELECT 1 FROM credit_installments WHERE contract_id = k.id AND status IN ('aberto', 'parcial')) THEN
          UPDATE credit_contracts SET status = 'quitado' WHERE id = k.id;
        END IF;
        INSERT INTO sale_events (sale_id, store_id, event, detail) VALUES (k.sale_id, _store_id, 'recebimento_crediario', jsonb_build_object('amount', _value, 'method', 'pix', 'origem', 'asaas'));
        UPDATE asaas_charges SET status = 'pago', entry_id = e, note = NULL, updated_at = now() WHERE id = c.id;
        res := 'pago';
      END IF;
    END IF;
  ELSIF _type = 'PAYMENT_REFUNDED' THEN
    UPDATE asaas_charges SET status = 'estornada', updated_at = now(),
      note = CASE WHEN c.entry_id IS NOT NULL THEN 'Devolvido no Asaas. Estorne o recebimento no Financeiro.' ELSE 'Devolvido no Asaas.' END WHERE id = c.id;
    res := 'estornada';
  ELSIF _type = 'PAYMENT_DELETED' AND c.status IN ('criando', 'pendente') THEN
    UPDATE asaas_charges SET status = 'cancelada', updated_at = now() WHERE id = c.id;
    res := 'cancelada';
  ELSE res := 'sem_efeito';
  END IF;
  UPDATE asaas_events SET result = res WHERE store_id = _store_id AND event_id = _event_id;
  RETURN res;
END $$;

REVOKE ALL ON FUNCTION public.mdm_billing_settings_save(uuid, text, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mdm_billing_settings_save(uuid, text, int) TO authenticated;
REVOKE ALL ON FUNCTION public.asaas_payment_apply(uuid, text, text, text, numeric, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.asaas_payment_apply(uuid, text, text, text, numeric, date) TO service_role;
