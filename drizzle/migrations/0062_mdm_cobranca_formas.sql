-- MDM: além do Pix, cobrança por cartão de crédito e débito (sempre no link do Asaas; o sistema nunca vê o cartão),
-- com mensagem, prazo de sugestão de bloqueio e liga/desliga por forma. Substitui mdm_billing_settings na tela.

CREATE TABLE public.mdm_billing_methods (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  method text NOT NULL CHECK (method IN ('pix', 'cartao_credito', 'cartao_debito')),
  enabled boolean NOT NULL DEFAULT true,
  message_template text NOT NULL CHECK (length(message_template) BETWEEN 1 AND 1000),
  block_suggest_days int NOT NULL DEFAULT 2 CHECK (block_suggest_days BETWEEN 1 AND 60),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  PRIMARY KEY (store_id, method)
);
ALTER TABLE public.mdm_billing_methods ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mdm_billing_methods FROM anon, authenticated;
GRANT ALL ON public.mdm_billing_methods TO service_role;
GRANT SELECT ON public.mdm_billing_methods TO authenticated;
CREATE POLICY "members read billing methods" ON public.mdm_billing_methods FOR SELECT TO authenticated USING (public.is_store_member(store_id));
-- O que já foi salvo valia para o Pix.
INSERT INTO public.mdm_billing_methods (store_id, method, message_template, block_suggest_days, updated_by)
  SELECT store_id, 'pix', message_template, block_suggest_days, updated_by FROM public.mdm_billing_settings WHERE message_template IS NOT NULL;

CREATE FUNCTION public.mdm_billing_method_save(_store_id uuid, _method text, _enabled boolean, _template text, _days int) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.has_store_permission(_store_id, 'manage_team') THEN RAISE EXCEPTION 'Sem permissão para mudar as regras de cobrança.'; END IF;
  IF _method IS NULL OR _method NOT IN ('pix', 'cartao_credito', 'cartao_debito') THEN RAISE EXCEPTION 'Forma de pagamento inválida.'; END IF;
  IF length(btrim(coalesce(_template, ''))) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Escreva a mensagem (até 1000 caracteres).'; END IF;
  IF _days IS NULL OR _days NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'O prazo deve ficar entre 1 e 60 dias.'; END IF;
  INSERT INTO mdm_billing_methods (store_id, method, enabled, message_template, block_suggest_days, updated_by)
  VALUES (_store_id, _method, coalesce(_enabled, true), btrim(_template), _days, auth.uid())
  ON CONFLICT (store_id, method) DO UPDATE SET enabled = excluded.enabled, message_template = excluded.message_template,
    block_suggest_days = excluded.block_suggest_days, updated_by = excluded.updated_by, updated_at = now();
END $$;

-- 'confirmado' = cartão aprovado, dinheiro ainda não liberado. attention = contestação ou estorno parcial para alguém olhar.
ALTER TABLE public.asaas_charges
  ADD COLUMN method text NOT NULL DEFAULT 'pix' CHECK (method IN ('pix', 'cartao_credito', 'cartao_debito')),
  ADD COLUMN attention boolean NOT NULL DEFAULT false,
  DROP CONSTRAINT asaas_charges_status_check,
  ADD CONSTRAINT asaas_charges_status_check CHECK (status IN ('criando', 'pendente', 'confirmado', 'pago', 'revisar', 'cancelada', 'estornada'));

-- Aplica um aviso do Asaas (idempotente por evento e por cobrança; quita SÓ a parcela da cobrança).
-- Pix recebido entra como pago. Cartão confirmado quita a parcela e lança o valor líquido como a receber (taxa em fee), como
-- sale_payment_to_finance; quando o Asaas libera, esse mesmo lançamento vira pago. Estorno reabre a parcela e desfaz o lançamento.
-- Divergência vira "revisar", sem lançar nada. Sandbox nunca mexe no Financeiro.
DROP FUNCTION public.asaas_payment_apply(uuid, text, text, text, numeric, date);
CREATE FUNCTION public.asaas_payment_apply(_store_id uuid, _event_id text, _type text, _payment_id text, _value numeric, _net numeric,
  _billing text, _paid_on date, _credit_on date) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c asaas_charges; i credit_installments; k credit_contracts; s sales; fe financial_entries; acc uuid; e uuid; res text; why text;
  today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  d date := coalesce(_paid_on, today);
  card boolean := coalesce(_billing, '') IN ('CREDIT_CARD', 'DEBIT_CARD');
  m text := CASE _billing WHEN 'CREDIT_CARD' THEN 'cartao_credito' WHEN 'DEBIT_CARD' THEN 'cartao_debito' ELSE 'pix' END;
  net numeric(12,2) := CASE WHEN card AND _net > 0 AND _net <= _value THEN _net ELSE _value END;
  received boolean := _type = 'PAYMENT_RECEIVED';
BEGIN
  INSERT INTO asaas_events (store_id, event_id, type, asaas_payment_id) VALUES (_store_id, _event_id, _type, _payment_id) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicado'; END IF;
  -- Mesma ordem de travas de receive_installments (contrato antes da parcela).
  SELECT cc.* INTO k FROM asaas_charges a JOIN credit_installments ci ON ci.id = a.installment_id JOIN credit_contracts cc ON cc.id = ci.contract_id
    WHERE a.store_id = _store_id AND a.asaas_payment_id = _payment_id FOR UPDATE OF cc;
  SELECT * INTO c FROM asaas_charges WHERE store_id = _store_id AND asaas_payment_id = _payment_id FOR UPDATE;
  IF NOT FOUND THEN res := 'ignorado';

  ELSIF received OR (_type = 'PAYMENT_CONFIRMED' AND card) THEN
    IF c.status IN ('confirmado', 'pago') AND c.attention THEN -- contestação vencida pela loja
      UPDATE asaas_charges SET attention = false, note = NULL, updated_at = now() WHERE id = c.id;
    END IF;
    IF c.status IN ('pago', 'revisar', 'estornada') OR (c.status = 'confirmado' AND NOT received) THEN res := 'ja_aplicado';
    ELSIF c.environment = 'sandbox' THEN
      UPDATE asaas_charges SET status = CASE WHEN received THEN 'pago' ELSE 'confirmado' END, note = 'Teste (sandbox): nada foi lançado no Financeiro.', updated_at = now() WHERE id = c.id;
      res := 'teste';
    ELSE
      SELECT x.account_id INTO acc FROM asaas_connections x JOIN financial_accounts f ON f.id = x.account_id AND f.store_id = _store_id AND f.active WHERE x.store_id = _store_id;
      IF c.status = 'confirmado' THEN -- dinheiro do cartão liberado
        SELECT * INTO fe FROM financial_entries WHERE id = c.entry_id FOR UPDATE;
        IF fe.status = 'pago' THEN res := 'pago'; -- já baixado à mão no Financeiro
        ELSIF fe.status = 'pendente' AND acc IS NOT NULL THEN
          UPDATE financial_entries SET status = 'pago', account_id = acc, amount = net, paid_amount = net, fee = c.amount - net, paid_at = today, updated_at = now() WHERE id = fe.id;
          res := 'pago';
        ELSE res := 'revisar';
        END IF;
        UPDATE asaas_charges SET status = res, updated_at = now(),
          note = CASE WHEN res = 'revisar' THEN 'O Asaas liberou o dinheiro do cartão, mas o lançamento não pôde ser baixado. Confira no Financeiro.' END WHERE id = c.id;
      ELSE
        SELECT * INTO i FROM credit_installments WHERE id = c.installment_id FOR UPDATE;
        SELECT * INTO s FROM sales WHERE id = k.sale_id;
        why := CASE
          WHEN acc IS NULL THEN 'A conta de destino do Financeiro não está disponível.'
          WHEN s.status <> 'concluida' OR k.status <> 'ativo' THEN 'O crediário não está mais ativo.'
          WHEN i.status NOT IN ('aberto', 'parcial') THEN 'A parcela já estava paga.'
          WHEN _value IS DISTINCT FROM c.amount THEN 'O valor pago é diferente da cobrança.'
          WHEN _value > i.amount - i.paid_amount THEN 'O valor pago é maior que o saldo da parcela.' END;
        IF why IS NOT NULL THEN
          UPDATE asaas_charges SET status = 'revisar', note = 'Pagamento feito no Asaas, sem baixa automática. ' || why, updated_at = now() WHERE id = c.id;
          res := 'revisar';
        ELSE
          INSERT INTO financial_entries (store_id, account_id, kind, amount, paid_amount, fee, description, method, status, due_date, competence_date, paid_at, sale_id, client_id, contract_id, client_token)
          VALUES (_store_id, CASE WHEN received THEN acc END, 'entrada', net, CASE WHEN received THEN net ELSE 0 END, _value - net,
            CASE m WHEN 'pix' THEN 'Pix' WHEN 'cartao_credito' THEN 'Cartão de crédito' ELSE 'Cartão de débito' END
              || ' Asaas — venda nº ' || coalesce(s.receipt_number::text, '—') || ' · parcela ' || i.number,
            m, CASE WHEN received THEN 'pago' ELSE 'pendente' END, CASE WHEN received THEN d ELSE coalesce(_credit_on, d) END, d,
            CASE WHEN received THEN d END, k.sale_id, k.client_id, k.id, 'asaas:' || _payment_id) RETURNING id INTO e;
          UPDATE credit_installments SET paid_amount = paid_amount + _value,
            status = CASE WHEN paid_amount + _value >= amount THEN 'pago' ELSE 'parcial' END,
            paid_at = CASE WHEN paid_amount + _value >= amount THEN d ELSE paid_at END WHERE id = i.id;
          IF NOT EXISTS (SELECT 1 FROM credit_installments WHERE contract_id = k.id AND status IN ('aberto', 'parcial')) THEN
            UPDATE credit_contracts SET status = 'quitado' WHERE id = k.id;
          END IF;
          INSERT INTO sale_events (sale_id, store_id, event, detail) VALUES (k.sale_id, _store_id, 'recebimento_crediario', jsonb_build_object('amount', _value, 'method', m, 'origem', 'asaas'));
          res := CASE WHEN received THEN 'pago' ELSE 'confirmado' END;
          UPDATE asaas_charges SET status = res, entry_id = e, note = NULL, updated_at = now() WHERE id = c.id;
        END IF;
      END IF;
    END IF;

  ELSIF _type = 'PAYMENT_REFUNDED' THEN
    IF c.status = 'estornada' THEN res := 'ja_aplicado';
    ELSE
      why := 'Devolvido no Asaas.';
      IF c.entry_id IS NOT NULL THEN
        SELECT * INTO fe FROM financial_entries WHERE id = c.entry_id FOR UPDATE;
        IF fe.status IN ('pendente', 'pago') AND fe.reversed_by IS NULL THEN
          IF fe.status = 'pendente' THEN
            UPDATE financial_entries SET status = 'cancelado', reversal_reason = 'Devolvido no Asaas', updated_at = now() WHERE id = fe.id;
          ELSE
            INSERT INTO financial_entries (store_id, account_id, kind, amount, paid_amount, description, method, status, due_date, competence_date, paid_at, sale_id, client_id, contract_id, reversal_of, reversal_reason)
            VALUES (_store_id, fe.account_id, 'saida', fe.amount, fe.amount, 'Estorno — ' || fe.description, fe.method, 'pago', today, today, today, fe.sale_id, fe.client_id, fe.contract_id, fe.id, 'Devolvido no Asaas') RETURNING id INTO e;
            UPDATE financial_entries SET status = 'estornado', reversed_by = e, updated_at = now() WHERE id = fe.id;
          END IF;
          UPDATE credit_installments SET paid_amount = greatest(paid_amount - c.amount, 0),
            status = CASE WHEN paid_amount - c.amount <= 0 THEN 'aberto' ELSE 'parcial' END, paid_at = NULL
            WHERE id = c.installment_id AND status IN ('pago', 'parcial');
          UPDATE credit_contracts SET status = 'ativo' WHERE id = k.id AND status = 'quitado';
          INSERT INTO sale_events (sale_id, store_id, event, detail) VALUES (k.sale_id, _store_id, 'estorno', jsonb_build_object('amount', c.amount, 'reason', 'Devolvido no Asaas'));
          why := 'Devolvido no Asaas. A parcela voltou a ficar em aberto.';
        END IF;
      END IF;
      UPDATE asaas_charges SET status = 'estornada', attention = false, note = why, updated_at = now() WHERE id = c.id;
      res := 'estornada';
    END IF;

  ELSIF _type IN ('PAYMENT_CHARGEBACK_REQUESTED', 'PAYMENT_PARTIALLY_REFUNDED') THEN
    UPDATE asaas_charges SET attention = true, updated_at = now(), note = CASE _type
      WHEN 'PAYMENT_CHARGEBACK_REQUESTED' THEN 'O cliente contestou este pagamento no cartão. Responda no Asaas. Nada mudou no Financeiro.'
      ELSE 'Parte do valor foi devolvida no Asaas. Ajuste o recebimento no Financeiro.' END WHERE id = c.id;
    res := 'atencao';
  ELSIF _type = 'PAYMENT_DELETED' AND c.status IN ('criando', 'pendente') THEN
    UPDATE asaas_charges SET status = 'cancelada', updated_at = now() WHERE id = c.id;
    res := 'cancelada';
  ELSE res := 'sem_efeito';
  END IF;
  UPDATE asaas_events SET result = res WHERE store_id = _store_id AND event_id = _event_id;
  RETURN res;
END $$;

REVOKE ALL ON FUNCTION public.mdm_billing_method_save(uuid, text, boolean, text, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mdm_billing_method_save(uuid, text, boolean, text, int) TO authenticated;
REVOKE ALL ON FUNCTION public.asaas_payment_apply(uuid, text, text, text, numeric, numeric, text, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.asaas_payment_apply(uuid, text, text, text, numeric, numeric, text, date, date) TO service_role;
