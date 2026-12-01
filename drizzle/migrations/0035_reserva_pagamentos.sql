-- Reserva de iPhone com controle de pagamentos (sinal + pagamentos posteriores até quitar).
-- A reserva continua sendo o status 'reservado' do aparelho; agora ela também tem um cadastro
-- (device_reservations) com valor total, cliente, vendedor e pagamentos (reservation_payments).
-- Cada pagamento entra no financeiro quando é recebido, pela mesma regra do PDV (cartão vira recebível da
-- operadora; Pix/dinheiro/outro entram pagos no caixa). Na conversão em venda, complete_reservation_sale
-- leva esses pagamentos para a venda e o gatilho sale_payment_to_finance só VINCULA os lançamentos já
-- existentes à venda (nunca cria outro), então nada é contado duas vezes.
-- Tudo é gravado só pelas funções security-definer abaixo; as tabelas são só leitura pelo RLS.

CREATE TABLE public.device_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE RESTRICT,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  seller_id uuid,
  total_amount numeric(12,2) NOT NULL CHECK (total_amount > 0),
  paid_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  payment_status text NOT NULL DEFAULT 'sem_pagamento' CHECK (payment_status IN ('sem_pagamento','parcial','quitado')),
  status text NOT NULL DEFAULT 'ativa' CHECK (status IN ('ativa','convertida','cancelada')),
  notes text,
  sale_id uuid REFERENCES public.sales(id),
  client_token text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  converted_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason text,
  CONSTRAINT device_reservations_paid_le_total CHECK (paid_amount <= total_amount)
);
CREATE UNIQUE INDEX device_reservations_one_active ON public.device_reservations (device_id) WHERE status = 'ativa';
CREATE UNIQUE INDEX device_reservations_token ON public.device_reservations (store_id, client_token) WHERE client_token IS NOT NULL;
CREATE INDEX device_reservations_store ON public.device_reservations (store_id, status, created_at DESC);

CREATE TABLE public.reservation_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  reservation_id uuid NOT NULL REFERENCES public.device_reservations(id) ON DELETE RESTRICT,
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  method public.payment_method NOT NULL CHECK (method <> 'crediario'),
  installments integer CHECK (installments BETWEEN 1 AND 24),
  paid_on date NOT NULL DEFAULT CURRENT_DATE,
  seller_id uuid NOT NULL,
  note text,
  is_deposit boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'valido' CHECK (status IN ('valido','estornado')),
  reversal_kind text CHECK (reversal_kind IN ('correcao','devolucao')),
  reversal_reason text,
  reversed_at timestamptz,
  reversed_by uuid,
  financial_entry_id uuid REFERENCES public.financial_entries(id),
  reversal_entry_id uuid REFERENCES public.financial_entries(id),
  sale_id uuid REFERENCES public.sales(id),
  sale_payment_id uuid REFERENCES public.sale_payments(id),
  client_token text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, client_token)
);
CREATE INDEX reservation_payments_reservation ON public.reservation_payments (reservation_id, created_at);

GRANT SELECT ON public.device_reservations, public.reservation_payments TO authenticated;
GRANT ALL ON public.device_reservations, public.reservation_payments TO service_role;
ALTER TABLE public.device_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservation_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "members read reservations" ON public.device_reservations FOR SELECT TO authenticated USING (public.is_store_member(store_id));
CREATE POLICY "members read reservation payments" ON public.reservation_payments FOR SELECT TO authenticated USING (public.is_store_member(store_id));

-- Recalcula o total pago (só pagamentos válidos) e a situação do pagamento.
CREATE OR REPLACE FUNCTION public.reservation_recalc(_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_paid numeric(12,2);
BEGIN
  SELECT coalesce(sum(amount), 0) INTO v_paid FROM reservation_payments WHERE reservation_id = _id AND status = 'valido';
  UPDATE device_reservations SET paid_amount = v_paid,
    payment_status = CASE WHEN v_paid <= 0 THEN 'sem_pagamento' WHEN v_paid >= total_amount THEN 'quitado' ELSE 'parcial' END,
    updated_at = now()
  WHERE id = _id;
END $$;
REVOKE ALL ON FUNCTION public.reservation_recalc(uuid) FROM PUBLIC, anon, authenticated;

-- Lançamento financeiro de um recebimento da reserva, pela mesma regra do PDV (sale_payment_to_finance).
CREATE OR REPLACE FUNCTION public.reservation_finance_entry(_store uuid, _method public.payment_method, _amount numeric, _date date, _client uuid, _description text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_account uuid; v_days int; v_fee_pct numeric; v_net numeric(12,2); v_id uuid;
BEGIN
  IF _method IN ('cartao_credito','cartao_debito') THEN
    SELECT cs.receive_days, cs.fee_pct INTO v_days, v_fee_pct FROM store_card_settings cs WHERE cs.store_id = _store AND cs.method = _method::text;
    v_days := coalesce(v_days, CASE WHEN _method = 'cartao_debito' THEN 1 ELSE 30 END);
    v_fee_pct := coalesce(v_fee_pct, 0);
    v_net := round(_amount * (1 - v_fee_pct / 100), 2);
    INSERT INTO financial_entries (store_id, account_id, kind, amount, paid_amount, description, method, status, due_date, competence_date, fee, client_id, created_by)
    VALUES (_store, NULL, 'entrada', v_net, 0, 'Recebível de operadora — ' || _description, _method::text, 'pendente', _date + v_days, _date, _amount - v_net, _client, auth.uid())
    RETURNING id INTO v_id;
  ELSE
    SELECT a.id INTO v_account FROM financial_accounts a WHERE a.store_id = _store AND a.type = 'caixa' AND a.active ORDER BY a.created_at LIMIT 1;
    IF v_account IS NOT NULL THEN
      INSERT INTO financial_entries (store_id, account_id, kind, amount, paid_amount, description, method, status, due_date, competence_date, paid_at, client_id, created_by)
      VALUES (_store, v_account, 'entrada', _amount, _amount, _description, _method::text, 'pago', _date, _date, _date, _client, auth.uid())
      RETURNING id INTO v_id;
    END IF;
  END IF;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.reservation_finance_entry(uuid, public.payment_method, numeric, date, uuid, text) FROM PUBLIC, anon, authenticated;

-- Registra um pagamento (sinal ou posterior). Idempotente pelo client_token; a reserva fica travada durante
-- o registro, então dois lançamentos simultâneos nunca passam do saldo.
CREATE OR REPLACE FUNCTION public.reservation_add_payment(_reservation_id uuid, _amount numeric, _method text, _installments integer, _paid_on date, _note text, _client_token text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r device_reservations%ROWTYPE; v_id uuid; v_balance numeric(12,2); v_method public.payment_method; v_entry uuid; v_first boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT * INTO r FROM device_reservations WHERE id = _reservation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reserva não encontrada.'; END IF;
  IF NOT has_store_permission(r.store_id, 'register_sales') THEN RAISE EXCEPTION 'Sem permissão para registrar pagamentos de reserva.'; END IF;
  IF coalesce(btrim(_client_token), '') = '' THEN RAISE EXCEPTION 'Envio sem identificador. Recarregue a página.'; END IF;
  SELECT id INTO v_id FROM reservation_payments WHERE store_id = r.store_id AND client_token = _client_token;
  IF FOUND THEN RETURN v_id; END IF;
  IF r.status <> 'ativa' THEN RAISE EXCEPTION 'Só é possível registrar pagamento em reserva ativa.'; END IF;
  IF _amount IS NULL OR _amount <= 0 THEN RAISE EXCEPTION 'Informe um valor maior que zero.'; END IF;
  IF _amount <> round(_amount, 2) THEN RAISE EXCEPTION 'Valor com mais de duas casas decimais.'; END IF;
  v_balance := r.total_amount - r.paid_amount;
  IF _amount > v_balance THEN RAISE EXCEPTION 'Valor maior que o saldo restante da reserva (R$ %).', to_char(v_balance, 'FM999G999G990D00'); END IF;
  BEGIN v_method := _method::public.payment_method; EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'Forma de pagamento inválida.'; END;
  IF v_method = 'crediario' THEN RAISE EXCEPTION 'Crediário não é aceito em pagamento de reserva.'; END IF;
  IF _installments IS NOT NULL AND v_method <> 'cartao_credito' THEN RAISE EXCEPTION 'Parcelas só no cartão de crédito.'; END IF;
  IF coalesce(_paid_on, CURRENT_DATE) > CURRENT_DATE THEN RAISE EXCEPTION 'A data do pagamento não pode ser futura.'; END IF;
  v_first := NOT EXISTS (SELECT 1 FROM reservation_payments WHERE reservation_id = r.id);
  v_entry := reservation_finance_entry(r.store_id, v_method, _amount, coalesce(_paid_on, CURRENT_DATE), r.client_id,
    CASE WHEN v_first THEN 'Reserva — sinal' ELSE 'Reserva — pagamento' END);
  INSERT INTO reservation_payments (store_id, reservation_id, amount, method, installments, paid_on, seller_id, note, is_deposit, financial_entry_id, client_token, created_by)
  VALUES (r.store_id, r.id, _amount, v_method, _installments, coalesce(_paid_on, CURRENT_DATE), auth.uid(), nullif(btrim(_note), ''), v_first, v_entry, _client_token, auth.uid())
  RETURNING id INTO v_id;
  PERFORM reservation_recalc(r.id);
  RETURN v_id;
END $$;

-- Cria a reserva (aparelho disponível, ou um aparelho já reservado sem cadastro — reservas antigas) com sinal opcional.
CREATE OR REPLACE FUNCTION public.reservation_create(_store_id uuid, _device_id uuid, _client_id uuid, _total numeric, _notes text, _deposit jsonb, _client_token text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE d devices%ROWTYPE; v_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF NOT has_store_permission(_store_id, 'register_sales') THEN RAISE EXCEPTION 'Sem permissão para reservar aparelhos.'; END IF;
  IF coalesce(btrim(_client_token), '') = '' THEN RAISE EXCEPTION 'Envio sem identificador. Recarregue a página.'; END IF;
  SELECT * INTO d FROM devices WHERE id = _device_id AND store_id = _store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aparelho não encontrado nesta loja.'; END IF;
  SELECT id INTO v_id FROM device_reservations WHERE store_id = _store_id AND client_token = _client_token;
  IF FOUND THEN RETURN v_id; END IF;
  IF d.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Aparelho excluído do estoque não pode ser reservado.'; END IF;
  IF EXISTS (SELECT 1 FROM device_reservations WHERE device_id = d.id AND status = 'ativa') THEN RAISE EXCEPTION 'Este aparelho já tem uma reserva ativa.'; END IF;
  IF d.status NOT IN ('disponivel','reservado') THEN RAISE EXCEPTION 'Só é possível reservar aparelhos disponíveis.'; END IF;
  IF _client_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM clients WHERE id = _client_id AND store_id = _store_id) THEN RAISE EXCEPTION 'Cliente não encontrado nesta loja.'; END IF;
  IF _total IS NULL OR _total <= 0 OR _total <> round(_total, 2) THEN RAISE EXCEPTION 'Informe o valor total do aparelho.'; END IF;
  IF d.min_price IS NOT NULL AND _total < d.min_price AND NOT has_store_permission(_store_id, 'give_discounts') THEN
    RAISE EXCEPTION 'Valor abaixo do mínimo autorizado para % sem permissão de desconto.', d.model;
  END IF;
  INSERT INTO device_reservations (store_id, device_id, client_id, seller_id, total_amount, notes, client_token, created_by)
  VALUES (_store_id, d.id, _client_id, auth.uid(), _total, nullif(btrim(_notes), ''), _client_token, auth.uid())
  RETURNING id INTO v_id;
  IF d.status = 'disponivel' THEN UPDATE devices SET status = 'reservado' WHERE id = d.id; END IF;
  IF _deposit IS NOT NULL AND coalesce((_deposit->>'amount')::numeric, 0) > 0 THEN
    PERFORM reservation_add_payment(v_id, (_deposit->>'amount')::numeric, _deposit->>'method', nullif(_deposit->>'installments', '')::int,
      coalesce(nullif(_deposit->>'paid_on', '')::date, CURRENT_DATE), _deposit->>'note', _client_token || ':sinal');
  END IF;
  RETURN v_id;
END $$;

-- Estorno de um pagamento da reserva (permissão de estornar recebimentos), com motivo.
--   'correcao'  = lançamento feito por engano: o dinheiro não entrou. O lançamento financeiro é anulado
--                 (cancelado se ainda pendente; estornado com contrapartida se já pago).
--   'devolucao' = o dinheiro entrou e foi devolvido ao cliente: o recebimento fica e entra uma saída de devolução.
CREATE OR REPLACE FUNCTION public.reservation_reverse_payment(_payment_id uuid, _kind text, _reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p reservation_payments%ROWTYPE; r device_reservations%ROWTYPE; e financial_entries%ROWTYPE; v_rev uuid; v_account uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT * INTO p FROM reservation_payments WHERE id = _payment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pagamento não encontrado.'; END IF;
  SELECT * INTO r FROM device_reservations WHERE id = p.reservation_id FOR UPDATE;
  SELECT * INTO p FROM reservation_payments WHERE id = _payment_id FOR UPDATE;
  IF NOT has_store_permission(p.store_id, 'reverse_payments') THEN RAISE EXCEPTION 'Sem permissão para estornar pagamentos.'; END IF;
  IF p.status <> 'valido' THEN RAISE EXCEPTION 'Este pagamento já foi estornado.'; END IF;
  IF p.sale_id IS NOT NULL THEN RAISE EXCEPTION 'Este pagamento já faz parte da venda. Use o estorno pela venda.'; END IF;
  IF _kind NOT IN ('correcao','devolucao') THEN RAISE EXCEPTION 'Tipo de estorno inválido.'; END IF;
  IF coalesce(btrim(_reason), '') = '' THEN RAISE EXCEPTION 'Informe o motivo do estorno.'; END IF;
  IF p.financial_entry_id IS NOT NULL THEN SELECT * INTO e FROM financial_entries WHERE id = p.financial_entry_id FOR UPDATE; END IF;
  IF _kind = 'correcao' THEN
    IF e.id IS NOT NULL AND e.status IN ('pendente','parcial') AND e.paid_amount = 0 THEN
      UPDATE financial_entries SET status = 'cancelado', reversal_reason = btrim(_reason), updated_at = now() WHERE id = e.id;
    ELSIF e.id IS NOT NULL AND e.status IN ('pago','parcial') AND e.reversed_by IS NULL THEN
      INSERT INTO financial_entries (store_id, account_id, kind, amount, paid_amount, description, method, status, due_date, competence_date, paid_at, client_id, reversal_of, reversal_reason, created_by)
      VALUES (e.store_id, e.account_id, 'saida', e.paid_amount, e.paid_amount, 'Estorno (correção) — ' || e.description, e.method, 'pago', CURRENT_DATE, CURRENT_DATE, CURRENT_DATE, e.client_id, e.id, btrim(_reason), auth.uid())
      RETURNING id INTO v_rev;
      UPDATE financial_entries SET status = 'estornado', reversed_by = v_rev, updated_at = now() WHERE id = e.id;
    END IF;
  ELSE
    SELECT a.id INTO v_account FROM financial_accounts a WHERE a.store_id = p.store_id AND a.type = 'caixa' AND a.active ORDER BY a.created_at LIMIT 1;
    INSERT INTO financial_entries (store_id, account_id, kind, amount, paid_amount, description, method, status, due_date, competence_date, paid_at, client_id, is_refund, reversal_reason, created_by)
    VALUES (p.store_id, v_account, 'saida', p.amount, p.amount, 'Devolução ao cliente — reserva', p.method::text, 'pago', CURRENT_DATE, CURRENT_DATE, CURRENT_DATE, r.client_id, true, btrim(_reason), auth.uid())
    RETURNING id INTO v_rev;
  END IF;
  UPDATE reservation_payments SET status = 'estornado', reversal_kind = _kind, reversal_reason = btrim(_reason), reversed_at = now(), reversed_by = auth.uid(), reversal_entry_id = v_rev
  WHERE id = p.id;
  PERFORM reservation_recalc(r.id);
END $$;

-- Cancela a reserva: o aparelho volta a disponível; o histórico de pagamentos é mantido.
-- Pagamentos ainda válidos aparecem como "a devolver" e são resolvidos pelo estorno (devolução).
CREATE OR REPLACE FUNCTION public.reservation_cancel(_reservation_id uuid, _reason text)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r device_reservations%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT * INTO r FROM device_reservations WHERE id = _reservation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reserva não encontrada.'; END IF;
  IF NOT has_store_permission(r.store_id, 'register_sales') THEN RAISE EXCEPTION 'Sem permissão para cancelar reservas.'; END IF;
  IF r.status = 'cancelada' THEN RETURN r.paid_amount; END IF;
  IF r.status <> 'ativa' THEN RAISE EXCEPTION 'Reserva já convertida em venda. Cancele pela venda.'; END IF;
  IF coalesce(btrim(_reason), '') = '' THEN RAISE EXCEPTION 'Informe o motivo do cancelamento.'; END IF;
  PERFORM 1 FROM devices WHERE id = r.device_id FOR UPDATE;
  UPDATE device_reservations SET status = 'cancelada', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = btrim(_reason), updated_at = now() WHERE id = r.id;
  UPDATE devices SET status = 'disponivel' WHERE id = r.device_id AND status = 'reservado';
  RETURN r.paid_amount;
END $$;

-- Liberar reserva pelo botão antigo do aparelho: se a reserva tem cadastro, ela é cancelada pela reserva.
CREATE OR REPLACE FUNCTION public.set_device_reservation(_device_id uuid, _reserve boolean, _note text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _dev public.devices%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT * INTO _dev FROM public.devices WHERE id = _device_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aparelho não encontrado.'; END IF;
  IF NOT public.has_store_permission(_dev.store_id, 'register_sales') THEN RAISE EXCEPTION 'Sem permissão para reservar aparelhos.'; END IF;
  IF EXISTS (SELECT 1 FROM public.device_reservations WHERE device_id = _device_id AND status = 'ativa') THEN
    RAISE EXCEPTION 'Este aparelho tem uma reserva cadastrada. Cancele ou finalize pela página da reserva.';
  END IF;
  IF _reserve THEN
    IF _dev.status <> 'disponivel' THEN RAISE EXCEPTION 'Só é possível reservar aparelhos disponíveis.'; END IF;
    UPDATE public.devices SET status = 'reservado' WHERE id = _device_id;
  ELSE
    IF _dev.status <> 'reservado' THEN RAISE EXCEPTION 'Este aparelho não está reservado.'; END IF;
    UPDATE public.devices SET status = 'disponivel' WHERE id = _device_id;
  END IF;
  IF _note IS NOT NULL AND length(trim(_note)) > 0 THEN
    INSERT INTO public.device_movements (store_id, device_id, from_status, to_status, note, created_by)
    VALUES (_dev.store_id, _device_id, _dev.status, CASE WHEN _reserve THEN 'reservado'::public.device_status ELSE 'disponivel'::public.device_status END, trim(_note), auth.uid());
  END IF;
END $$;

-- Um aparelho com reserva cadastrada só é vendido pela própria reserva (para os pagamentos irem junto).
CREATE OR REPLACE FUNCTION public.sale_items_reservation_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_res uuid;
BEGIN
  SELECT id INTO v_res FROM device_reservations WHERE device_id = NEW.device_id AND status = 'ativa';
  IF FOUND AND coalesce(current_setting('mli.reservation_id', true), '') <> v_res::text THEN
    RAISE EXCEPTION 'Este aparelho tem uma reserva ativa com pagamentos. Finalize a venda pela reserva (Reservas → Finalizar venda).';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sale_items_reservation_guard BEFORE INSERT ON public.sale_items FOR EACH ROW EXECUTE FUNCTION public.sale_items_reservation_guard();

-- Pagamentos da venda → financeiro. Igual ao anterior, mas os pagamentos que vieram da reserva (fila
-- mli.reservation_queue, na mesma ordem em que entram na venda) apenas vinculam o lançamento já existente.
CREATE OR REPLACE FUNCTION public.sale_payment_to_finance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_account uuid;
  v_days int;
  v_fee_pct numeric;
  v_net numeric(12,2);
  v_date date;
  v_queue text;
  v_rp public.reservation_payments%ROWTYPE;
BEGIN
  v_queue := coalesce(current_setting('mli.reservation_queue', true), '');
  IF v_queue <> '' THEN
    PERFORM set_config('mli.reservation_queue', CASE WHEN position(',' IN v_queue) > 0 THEN substr(v_queue, position(',' IN v_queue) + 1) ELSE '' END, true);
    SELECT * INTO v_rp FROM public.reservation_payments
      WHERE id = split_part(v_queue, ',', 1)::uuid AND store_id = NEW.store_id AND status = 'valido' AND sale_id IS NULL
        AND reservation_id::text = coalesce(current_setting('mli.reservation_id', true), '')
      FOR UPDATE;
    IF NOT FOUND OR v_rp.amount <> NEW.amount OR v_rp.method <> NEW.method THEN
      RAISE EXCEPTION 'Os pagamentos da reserva mudaram durante a finalização. Recarregue a página e tente de novo.';
    END IF;
    UPDATE public.reservation_payments SET sale_id = NEW.sale_id, sale_payment_id = NEW.id WHERE id = v_rp.id;
    IF v_rp.financial_entry_id IS NOT NULL THEN
      UPDATE public.financial_entries SET sale_id = NEW.sale_id, updated_at = now() WHERE id = v_rp.financial_entry_id;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.method = 'crediario' THEN RETURN NEW; END IF;
  SELECT s.created_at::date INTO v_date FROM public.sales s WHERE s.id = NEW.sale_id;
  IF NEW.method IN ('cartao_credito','cartao_debito') THEN
    SELECT cs.receive_days, cs.fee_pct INTO v_days, v_fee_pct
      FROM public.store_card_settings cs WHERE cs.store_id = NEW.store_id AND cs.method = NEW.method::text;
    v_days := COALESCE(v_days, CASE WHEN NEW.method = 'cartao_debito' THEN 1 ELSE 30 END);
    v_fee_pct := COALESCE(v_fee_pct, 0);
    v_net := round(NEW.amount * (1 - v_fee_pct / 100), 2);
    INSERT INTO public.financial_entries (store_id, account_id, kind, amount, paid_amount, description, method, status, due_date, competence_date, fee, sale_id)
    VALUES (NEW.store_id, NULL, 'entrada', v_net, 0, 'Recebível de operadora — venda', NEW.method::text, 'pendente', v_date + v_days, v_date, NEW.amount - v_net, NEW.sale_id);
  ELSE
    SELECT a.id INTO v_account FROM public.financial_accounts a
      WHERE a.store_id = NEW.store_id AND a.type = 'caixa' AND a.active ORDER BY a.created_at LIMIT 1;
    IF v_account IS NOT NULL THEN
      INSERT INTO public.financial_entries (store_id, account_id, kind, amount, paid_amount, description, method, status, due_date, competence_date, paid_at, sale_id)
      VALUES (NEW.store_id, v_account, 'entrada', NEW.amount, NEW.amount, 'Venda — recebimento', NEW.method::text, 'pago', v_date, v_date, v_date, NEW.sale_id);
    END IF;
  END IF;
  RETURN NEW;
END $function$;

-- Finaliza a venda da reserva pelo fluxo normal (complete_sale): os pagamentos já registrados entram
-- primeiro como pagos (sem novo lançamento) e o PDV cobra só o saldo. O aparelho vai pelo valor total da
-- reserva. Repetir a finalização devolve a mesma venda.
CREATE OR REPLACE FUNCTION public.complete_reservation_sale(_reservation_id uuid, _client_id uuid, _items jsonb, _discount numeric, _payments jsonb, _trade_in jsonb, _notes text, _client_token text, _evaluation_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r device_reservations%ROWTYPE; v_sale uuid; v_prior jsonb; v_queue text; v_item jsonb; v_found boolean := false;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT * INTO r FROM device_reservations WHERE id = _reservation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reserva não encontrada.'; END IF;
  IF NOT has_store_permission(r.store_id, 'register_sales') THEN RAISE EXCEPTION 'Sem permissão para registrar vendas.'; END IF;
  IF r.status = 'convertida' AND r.sale_id IS NOT NULL THEN RETURN r.sale_id; END IF;
  IF r.status <> 'ativa' THEN RAISE EXCEPTION 'Esta reserva foi cancelada.'; END IF;
  IF _items IS NULL OR jsonb_typeof(_items) <> 'array' THEN RAISE EXCEPTION 'A venda precisa de ao menos um item válido.'; END IF;
  FOR v_item IN SELECT * FROM jsonb_array_elements(_items) LOOP
    IF v_item->>'device_id' = r.device_id::text THEN
      v_found := true;
      IF (v_item->>'price')::numeric(12,2) <> r.total_amount THEN
        RAISE EXCEPTION 'O aparelho reservado entra na venda pelo valor da reserva (R$ %).', to_char(r.total_amount, 'FM999G999G990D00');
      END IF;
    END IF;
  END LOOP;
  IF NOT v_found THEN RAISE EXCEPTION 'O aparelho da reserva precisa estar na venda.'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('method', method, 'amount', amount, 'installments', installments) ORDER BY created_at, id), '[]'::jsonb),
         coalesce(string_agg(id::text, ',' ORDER BY created_at, id), '')
    INTO v_prior, v_queue
    FROM reservation_payments WHERE reservation_id = r.id AND status = 'valido' AND sale_id IS NULL;
  PERFORM set_config('mli.reservation_id', r.id::text, true);
  PERFORM set_config('mli.reservation_queue', v_queue, true);
  v_sale := complete_sale_evaluated(r.store_id, coalesce(_client_id, r.client_id), _items, _discount,
    v_prior || coalesce(_payments, '[]'::jsonb), _trade_in, _notes, _client_token, _evaluation_id);
  IF coalesce(current_setting('mli.reservation_queue', true), '') <> '' THEN
    RAISE EXCEPTION 'Não foi possível levar os pagamentos da reserva para a venda. Recarregue a página e tente de novo.';
  END IF;
  PERFORM set_config('mli.reservation_id', '', true);
  UPDATE device_reservations SET status = 'convertida', sale_id = v_sale, converted_at = now(), updated_at = now() WHERE id = r.id;
  RETURN v_sale;
END $$;

REVOKE ALL ON FUNCTION public.reservation_add_payment(uuid, numeric, text, integer, date, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reservation_create(uuid, uuid, uuid, numeric, text, jsonb, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reservation_reverse_payment(uuid, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reservation_cancel(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.complete_reservation_sale(uuid, uuid, jsonb, numeric, jsonb, jsonb, text, text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sale_items_reservation_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reservation_add_payment(uuid, numeric, text, integer, date, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reservation_create(uuid, uuid, uuid, numeric, text, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reservation_reverse_payment(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reservation_cancel(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_reservation_sale(uuid, uuid, jsonb, numeric, jsonb, jsonb, text, text, uuid) TO authenticated;
