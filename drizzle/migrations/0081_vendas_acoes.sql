-- Ações da lista de Vendas (editar, trocar/devolver, cancelar venda importada, arquivos e histórico).
-- 1) Venda do Gestão: `sale_edit` altera a venda no lugar, com estoque e financeiro consistentes. O recibo anterior fica
--    guardado em sale_events (detail.previous). Nada muda com NFC-e ativa ou contrato de crediário.
-- 2) Venda importada do Mercado Phone: `historical_sale_edit` altera só o Gestão (nunca o Mercado Phone); estoque e lucro acompanham.
-- 3) `historical_sale_cancel` tira a venda dos relatórios, devolve o estoque e guarda a cópia em historical_sales_cancelled;
--    a sincronização automática não traz de volta uma venda cancelada aqui.
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS edited_at timestamptz;
ALTER TABLE public.historical_sales ADD COLUMN IF NOT EXISTS edited_at timestamptz;
ALTER TABLE public.historical_sale_items ADD COLUMN IF NOT EXISTS accessory_id uuid REFERENCES public.accessories(id) ON DELETE SET NULL;

CREATE TABLE public.historical_sale_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  historical_sale_id uuid NOT NULL,
  actor uuid DEFAULT auth.uid(),
  event text NOT NULL CHECK (event IN ('editada','troca','cancelada')),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX historical_sale_events_sale ON public.historical_sale_events (historical_sale_id, created_at);
CREATE TABLE public.historical_sales_cancelled (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  source_sale_id text,
  sold_on date NOT NULL,
  client_name text NOT NULL,
  seller_name text,
  lead_source text,
  total numeric(12,2) NOT NULL,
  items jsonb NOT NULL,
  reason text NOT NULL,
  cancelled_by uuid,
  cancelled_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX historical_sales_cancelled_store ON public.historical_sales_cancelled (store_id, source_sale_id);
ALTER TABLE public.historical_sale_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.historical_sales_cancelled ENABLE ROW LEVEL SECURITY;
CREATE POLICY "members read historical sale events" ON public.historical_sale_events FOR SELECT TO authenticated USING (public.is_store_member(store_id));
CREATE POLICY "members read cancelled historical sales" ON public.historical_sales_cancelled FOR SELECT TO authenticated USING (public.is_store_member(store_id));
REVOKE ALL ON public.historical_sale_events, public.historical_sales_cancelled FROM anon, authenticated;
GRANT SELECT ON public.historical_sale_events, public.historical_sales_cancelled TO authenticated;
GRANT ALL ON public.historical_sale_events, public.historical_sales_cancelled TO service_role;

-- Aparelho devolvido volta ao estoque ou vai para a assistência; só se ainda estiver vendido por esta venda.
CREATE OR REPLACE FUNCTION public.sale_device_back(_device uuid, _to public.device_status, _note text, _historical boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE d devices%ROWTYPE;
BEGIN
  SELECT * INTO d FROM devices WHERE id = _device FOR UPDATE;
  IF d.id IS NULL OR d.status <> 'vendido' OR d.archived_at IS NOT NULL THEN RETURN false; END IF;
  IF _historical AND (EXISTS (SELECT 1 FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE si.device_id = d.id AND s.status = 'concluida')
     OR coalesce((SELECT m.note FROM device_movements m WHERE m.device_id = d.id ORDER BY m.created_at DESC LIMIT 1), '') NOT LIKE 'Vendido no Mercado Phone%') THEN
    RETURN false;
  END IF;
  UPDATE devices SET status = _to WHERE id = d.id;
  UPDATE device_movements SET note = _note WHERE device_id = d.id AND to_status = _to AND note IS NULL;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.sale_edit(_sale_id uuid, _data jsonb, _mode text DEFAULT 'edicao') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  s sales%ROWTYPE; it jsonb; p record; r record; e financial_entries%ROWTYPE; dv devices%ROWTYPE; ac accessories%ROWTYPE;
  v_client uuid; v_seller uuid; v_items_total numeric(12,2) := 0; v_discount numeric(12,2); v_total numeric(12,2);
  v_received numeric(12,2); v_refunded numeric(12,2); v_excess numeric(12,2); v_balance numeric(12,2);
  v_price numeric(12,2); v_qty int; v_can_discount boolean; v_touch_items boolean; v_touch_pay boolean; v_touch_value boolean;
  v_kept uuid[] := '{}'; v_note text; v_reason text := nullif(left(btrim(coalesce(_data->>'reason','')), 500), '');
  v_to device_status; v_bad boolean; v_account uuid; v_rev uuid; v_method text; v_prev jsonb; v_added numeric(12,2) := 0;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF _mode NOT IN ('edicao','troca') THEN RAISE EXCEPTION 'Operação inválida.'; END IF;
  SELECT * INTO s FROM sales WHERE id = _sale_id;
  IF NOT FOUND OR NOT has_store_permission(s.store_id, 'register_sales') THEN RAISE EXCEPTION 'Venda não encontrada ou sem permissão para editar.'; END IF;
  -- Mesma ordem de travas de complete_sale: loja primeiro, depois venda e estoque.
  PERFORM 1 FROM stores WHERE id = s.store_id FOR UPDATE;
  SELECT * INTO s FROM sales WHERE id = _sale_id FOR UPDATE;
  IF s.status <> 'concluida' THEN RAISE EXCEPTION 'Venda cancelada não pode ser alterada.'; END IF;
  IF NOT (_data ? 'version') OR s.edited_at IS DISTINCT FROM nullif(_data->>'version','')::timestamptz THEN
    RAISE EXCEPTION 'Esta venda foi alterada depois que você abriu a tela. Recarregue e tente de novo.'; END IF;
  v_touch_items := _data ? 'items'; v_touch_pay := _data ? 'payments' OR _data ? 'add_payments';
  v_client := CASE WHEN _data ? 'client_id' THEN nullif(_data->>'client_id','')::uuid ELSE s.client_id END;
  v_seller := CASE WHEN _data ? 'seller_id' THEN nullif(_data->>'seller_id','')::uuid ELSE s.seller_id END;
  v_discount := CASE WHEN _data ? 'discount' THEN coalesce(nullif(_data->>'discount','')::numeric(12,2), 0) ELSE s.discount END;
  v_touch_value := v_touch_items OR v_touch_pay OR v_discount <> s.discount;
  IF _mode = 'troca' THEN
    IF NOT v_touch_items THEN RAISE EXCEPTION 'Informe os itens devolvidos.'; END IF;
    IF v_reason IS NULL THEN RAISE EXCEPTION 'Informe o motivo da troca ou devolução.'; END IF;
  END IF;
  IF v_touch_value AND NOT has_store_permission(s.store_id, 'cancel_sales') THEN RAISE EXCEPTION 'Alterar itens ou valores exige a permissão de cancelar vendas.'; END IF;
  IF v_client IS NOT NULL AND NOT EXISTS (SELECT 1 FROM clients WHERE id = v_client AND store_id = s.store_id) THEN RAISE EXCEPTION 'Cliente não encontrado nesta loja.'; END IF;
  IF v_seller IS DISTINCT FROM s.seller_id AND NOT EXISTS (SELECT 1 FROM store_members WHERE store_id = s.store_id AND user_id = v_seller AND deactivated_at IS NULL) THEN RAISE EXCEPTION 'Vendedor inválido.'; END IF;
  IF v_touch_value OR v_client IS DISTINCT FROM s.client_id THEN
    IF EXISTS (SELECT 1 FROM fiscal_documents f WHERE f.sale_id = s.id AND f.status IN ('em_validacao','processando','aguardando_consulta','autorizada')) THEN
      RAISE EXCEPTION 'Esta venda tem NFC-e em andamento ou autorizada. Cancele a nota antes de alterar cliente, itens ou valores.'; END IF;
    IF EXISTS (SELECT 1 FROM credit_contracts c WHERE c.sale_id = s.id AND c.status <> 'cancelado') THEN
      RAISE EXCEPTION 'Esta venda tem contrato de crediário. Cliente, itens e valores não podem ser alterados aqui.'; END IF;
  END IF;
  IF v_client IS DISTINCT FROM s.client_id THEN
    IF v_client IS NULL AND s.trade_in_value > 0 THEN RAISE EXCEPTION 'Venda com usado na troca exige cliente identificado.'; END IF;
    IF EXISTS (SELECT 1 FROM mdm_contracts m WHERE m.sale_id = s.id) THEN RAISE EXCEPTION 'Esta venda está ligada a um cadastro do MDM. O cliente não pode ser trocado aqui.'; END IF;
    UPDATE evaluations SET client_id = v_client WHERE sale_id = s.id AND store_id = s.store_id;
  END IF;
  v_can_discount := has_store_permission(s.store_id, 'give_discounts');
  IF v_discount < 0 THEN RAISE EXCEPTION 'Desconto inválido.'; END IF;
  IF v_discount > s.discount AND NOT v_can_discount THEN RAISE EXCEPTION 'Sem permissão para conceder desconto.'; END IF;
  v_note := CASE WHEN _mode = 'troca' THEN 'Troca/devolução' ELSE 'Edição' END || ' da venda nº ' || s.receipt_number;
  v_prev := jsonb_build_object('total', s.total, 'discount', s.discount, 'client_id', s.client_id, 'seller_id', s.seller_id, 'receipt', s.receipt_snapshot - 'store');

  IF v_touch_items THEN
    IF jsonb_typeof(_data->'items') <> 'array' OR jsonb_array_length(_data->'items') NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'A venda precisa de ao menos um item. Para desfazer tudo, use Cancelar venda.'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(_data->'items') x WHERE num_nonnulls(x->>'id', x->>'device_id', x->>'accessory_id') <> 1) THEN RAISE EXCEPTION 'Item inválido.'; END IF;
    SELECT coalesce(array_agg((x->>'id')::uuid) FILTER (WHERE x->>'id' IS NOT NULL), '{}') INTO v_kept FROM jsonb_array_elements(_data->'items') x;
    IF cardinality(v_kept) <> (SELECT count(DISTINCT u) FROM unnest(v_kept) u)
       OR cardinality(v_kept) <> (SELECT count(*) FROM (SELECT id FROM sale_items WHERE sale_id = s.id UNION ALL SELECT id FROM sale_product_items WHERE sale_id = s.id) z WHERE z.id = ANY(v_kept)) THEN
      RAISE EXCEPTION 'Item não pertence a esta venda.'; END IF;
    -- Retirados: voltam ao estoque; danificado vai para a assistência (aparelho) ou não volta (produto).
    FOR r IN SELECT * FROM sale_items WHERE sale_id = s.id AND NOT (id = ANY(v_kept)) LOOP
      v_bad := coalesce(_data->'damaged', '[]'::jsonb) ? r.id::text;
      v_to := CASE WHEN v_bad OR _data->>'return_to' = 'em_assistencia' THEN 'em_assistencia' ELSE 'disponivel' END;
      DELETE FROM sale_items WHERE id = r.id;
      IF NOT sale_device_back(r.device_id, v_to, v_note, false) THEN RAISE EXCEPTION 'O aparelho retirado não está mais como vendido no estoque. Confira o aparelho antes de alterar a venda.'; END IF;
    END LOOP;
    FOR r IN SELECT * FROM sale_product_items WHERE sale_id = s.id ORDER BY accessory_id LOOP
      SELECT x INTO it FROM jsonb_array_elements(_data->'items') x WHERE x->>'id' = r.id::text;
      IF NOT FOUND THEN v_qty := 0;
      ELSIF coalesce(it->>'quantity','') !~ '^[1-9][0-9]{0,5}$' THEN RAISE EXCEPTION 'Quantidade deve ser inteira e maior que zero.';
      ELSE v_qty := (it->>'quantity')::int; END IF;
      SELECT * INTO ac FROM accessories WHERE id = r.accessory_id FOR UPDATE;
      IF v_qty > r.quantity AND (ac.archived OR v_qty - r.quantity > ac.quantity) THEN RAISE EXCEPTION 'Quantidade acima do saldo disponível para % (saldo: %).', r.name, ac.quantity; END IF;
      IF v_qty <> r.quantity AND NOT (v_qty < r.quantity AND coalesce(_data->'damaged', '[]'::jsonb) ? r.id::text) THEN
        PERFORM set_config('product.reason', v_note, true); PERFORM set_config('product.sale_id', s.id::text, true);
        UPDATE accessories SET quantity = quantity + r.quantity - v_qty, archived = CASE WHEN v_qty < r.quantity THEN false ELSE archived END WHERE id = r.accessory_id;
        PERFORM set_config('product.reason', '', true); PERFORM set_config('product.sale_id', '', true);
      END IF;
      IF v_qty = 0 THEN
        DELETE FROM sale_product_costs WHERE sale_product_item_id = r.id; DELETE FROM sale_product_items WHERE id = r.id;
      END IF;
    END LOOP;
    FOR it IN SELECT x FROM jsonb_array_elements(_data->'items') x ORDER BY coalesce(x->>'device_id', x->>'accessory_id', x->>'id') LOOP
      v_price := (it->>'price')::numeric(12,2);
      IF v_price IS NULL OR v_price < 0 THEN RAISE EXCEPTION 'Preço inválido.'; END IF;
      IF it->>'id' IS NOT NULL THEN
        SELECT * INTO r FROM sale_items WHERE id = (it->>'id')::uuid AND sale_id = s.id;
        IF FOUND THEN
          IF v_price = 0 THEN RAISE EXCEPTION 'Preço inválido.'; END IF;
          IF v_price < r.price AND NOT v_can_discount THEN RAISE EXCEPTION 'Sem permissão para reduzir o preço.'; END IF;
          IF v_price <> r.price THEN UPDATE sale_items SET price = v_price WHERE id = r.id; UPDATE devices SET sale_price = v_price WHERE id = r.device_id; END IF;
        ELSE
          SELECT * INTO r FROM sale_product_items WHERE id = (it->>'id')::uuid AND sale_id = s.id;
          IF v_price < r.unit_price AND NOT v_can_discount THEN RAISE EXCEPTION 'Sem permissão para reduzir o preço.'; END IF;
          UPDATE sale_product_items SET unit_price = v_price, quantity = (it->>'quantity')::int WHERE id = r.id;
        END IF;
      ELSIF it->>'device_id' IS NOT NULL THEN
        IF v_price = 0 THEN RAISE EXCEPTION 'Preço inválido.'; END IF;
        SELECT * INTO dv FROM devices WHERE id = (it->>'device_id')::uuid AND store_id = s.store_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Aparelho não encontrado nesta loja.'; END IF;
        IF dv.status <> 'disponivel' OR dv.archived_at IS NOT NULL THEN RAISE EXCEPTION 'O aparelho % não está disponível.', dv.model; END IF;
        IF dv.min_price IS NOT NULL AND v_price < dv.min_price AND NOT v_can_discount THEN RAISE EXCEPTION 'Preço abaixo do mínimo autorizado para % sem permissão de desconto.', dv.model; END IF;
        INSERT INTO sale_items (sale_id, store_id, device_id, price) VALUES (s.id, s.store_id, dv.id, v_price);
        UPDATE devices SET status = 'vendido', sale_price = v_price WHERE id = dv.id;
      ELSE
        IF coalesce(it->>'quantity','') !~ '^[1-9][0-9]{0,5}$' THEN RAISE EXCEPTION 'Quantidade deve ser inteira e maior que zero.'; END IF;
        v_qty := (it->>'quantity')::int;
        SELECT * INTO ac FROM accessories WHERE id = (it->>'accessory_id')::uuid AND store_id = s.store_id FOR UPDATE;
        IF NOT FOUND OR ac.archived THEN RAISE EXCEPTION 'Produto não encontrado nesta loja.'; END IF;
        IF EXISTS (SELECT 1 FROM sale_product_items WHERE sale_id = s.id AND accessory_id = ac.id) THEN RAISE EXCEPTION 'Item repetido na venda. Informe a quantidade na mesma linha.'; END IF;
        IF v_qty > ac.quantity THEN RAISE EXCEPTION 'Quantidade acima do saldo disponível para % (saldo: %).', ac.name, ac.quantity; END IF;
        IF ac.sale_price IS NOT NULL AND v_price < ac.sale_price AND NOT v_can_discount THEN RAISE EXCEPTION 'Sem permissão para reduzir o preço do produto.'; END IF;
        INSERT INTO sale_product_items (sale_id, store_id, accessory_id, name, quantity, unit_price) VALUES (s.id, s.store_id, ac.id, ac.name, v_qty, v_price);
        PERFORM set_config('product.reason', v_note, true); PERFORM set_config('product.sale_id', s.id::text, true);
        UPDATE accessories SET quantity = quantity - v_qty WHERE id = ac.id;
        PERFORM set_config('product.reason', '', true); PERFORM set_config('product.sale_id', '', true);
      END IF;
    END LOOP;
  END IF;
  SELECT coalesce((SELECT sum(price) FROM sale_items WHERE sale_id = s.id), 0) + coalesce((SELECT sum(subtotal) FROM sale_product_items WHERE sale_id = s.id), 0) INTO v_items_total;
  IF v_items_total <= 0 THEN RAISE EXCEPTION 'A venda precisa de ao menos um item com valor. Para desfazer tudo, use Cancelar venda.'; END IF;
  v_total := v_items_total - v_discount;
  IF v_total < 0 THEN RAISE EXCEPTION 'Desconto maior que o total.'; END IF;

  v_received := s.amount_received;
  IF _data ? 'payments' THEN
    IF jsonb_typeof(_data->'payments') <> 'array' OR EXISTS (SELECT 1 FROM jsonb_array_elements(_data->'payments') x WHERE x->>'id' IS NULL AND ((x->>'amount') IS NULL OR (x->>'amount')::numeric(12,2) <= 0)) THEN RAISE EXCEPTION 'Pagamento com valor inválido.'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(_data->'payments') x WHERE x->>'id' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sale_payments sp WHERE sp.id::text = x->>'id' AND sp.sale_id = s.id)) THEN RAISE EXCEPTION 'Pagamento não pertence a esta venda.'; END IF;
    -- Pagamento retirado: o lançamento dele é estornado (já pago) ou cancelado (a receber); nunca apagado.
    FOR p IN SELECT * FROM sale_payments sp WHERE sp.sale_id = s.id AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(_data->'payments') x WHERE x->>'id' = sp.id::text) ORDER BY sp.created_at LOOP
      IF EXISTS (SELECT 1 FROM reservation_payments rp WHERE rp.sale_payment_id = p.id) THEN RAISE EXCEPTION 'Este pagamento veio da reserva e não pode ser retirado aqui.'; END IF;
      SELECT * INTO e FROM financial_entries f WHERE f.sale_id = s.id AND f.kind = 'entrada' AND NOT f.is_refund AND f.reversal_of IS NULL AND f.method = p.method::text
         AND f.status IN ('pago','pendente','parcial') AND f.amount + coalesce(f.fee, 0) = p.amount ORDER BY f.created_at LIMIT 1 FOR UPDATE;
      IF FOUND THEN
        IF NOT has_store_permission(s.store_id, 'reverse_payments') THEN RAISE EXCEPTION 'Sem permissão para estornar pagamentos.'; END IF;
        IF e.status = 'parcial' THEN RAISE EXCEPTION 'Este pagamento já foi recebido em parte. Ajuste pelo Financeiro.';
        ELSIF e.status = 'pendente' THEN
          UPDATE financial_entries SET status = 'cancelado', reversal_reason = v_note, updated_at = now() WHERE id = e.id;
        ELSE
          INSERT INTO financial_entries (store_id, account_id, kind, amount, paid_amount, description, method, status, due_date, competence_date, paid_at, client_id, sale_id, reversal_of, reversal_reason, created_by)
          VALUES (e.store_id, e.account_id, 'saida', e.paid_amount, e.paid_amount, 'Estorno (correção) — ' || e.description, e.method, 'pago', CURRENT_DATE, CURRENT_DATE, CURRENT_DATE, e.client_id, s.id, e.id, v_note, auth.uid()) RETURNING id INTO v_rev;
          UPDATE financial_entries SET status = 'estornado', reversed_by = v_rev, updated_at = now() WHERE id = e.id;
        END IF;
      ELSIF p.method <> 'crediario' AND EXISTS (SELECT 1 FROM financial_entries f WHERE f.sale_id = s.id) THEN
        RAISE EXCEPTION 'O lançamento deste pagamento já foi alterado no Financeiro. Ajuste por lá.';
      END IF;
      DELETE FROM sale_payments WHERE id = p.id;
      v_received := v_received - p.amount;
    END LOOP;
  END IF;
  FOR it IN SELECT x FROM jsonb_array_elements(coalesce(_data->'payments', '[]'::jsonb) || coalesce(_data->'add_payments', '[]'::jsonb)) x WHERE x->>'id' IS NULL LOOP
    v_price := (it->>'amount')::numeric(12,2);
    IF v_price IS NULL OR v_price <= 0 THEN RAISE EXCEPTION 'Pagamento com valor inválido.'; END IF;
    INSERT INTO sale_payments (sale_id, store_id, method, amount, installments, fee) VALUES (s.id, s.store_id, (it->>'method')::payment_method, v_price, nullif(it->>'installments','')::int, 0);
    v_received := v_received + v_price; v_added := v_added + v_price;
  END LOOP;

  SELECT coalesce(sum(f.amount), 0) INTO v_refunded FROM financial_entries f WHERE f.sale_id = s.id AND f.kind = 'saida' AND f.is_refund AND f.status = 'pago';
  v_excess := s.trade_in_value + v_received - v_refunded - v_total;
  IF v_excess > 0 THEN
    IF _mode <> 'troca' THEN RAISE EXCEPTION 'Pagamentos e troca excedem o total da venda. Ajuste os pagamentos ou use Trocar/devolver para reembolsar o cliente.'; END IF;
    IF v_added > 0 THEN RAISE EXCEPTION 'Há valor a devolver ao cliente: retire o pagamento novo.'; END IF;
    v_method := _data->'refund'->>'method';
    IF coalesce((_data->'refund'->>'amount')::numeric(12,2), 0) <> v_excess OR v_method IS NULL OR v_method NOT IN ('pix','dinheiro','cartao_credito','cartao_debito','outro') THEN
      RAISE EXCEPTION 'Confirme a devolução de R$ % ao cliente.', to_char(v_excess, 'FM999G990D00'); END IF;
    IF NOT has_store_permission(s.store_id, 'register_payments') THEN RAISE EXCEPTION 'Sem permissão para registrar reembolso.'; END IF;
    SELECT a.id INTO v_account FROM financial_accounts a WHERE a.store_id = s.store_id AND a.active AND (a.id::text = _data->'refund'->>'account_id' OR (_data->'refund'->>'account_id' IS NULL AND a.type = 'caixa')) ORDER BY a.created_at LIMIT 1;
    IF v_account IS NULL THEN RAISE EXCEPTION 'Escolha a conta de onde saiu o reembolso.'; END IF;
    INSERT INTO financial_entries (store_id, account_id, kind, amount, paid_amount, description, method, status, due_date, competence_date, paid_at, sale_id, client_id, is_refund, created_by)
    VALUES (s.store_id, v_account, 'saida', v_excess, v_excess, 'Devolução ao cliente — venda nº ' || s.receipt_number, v_method, 'pago', CURRENT_DATE, CURRENT_DATE, CURRENT_DATE, s.id, v_client, true, auth.uid());
    v_refunded := v_refunded + v_excess;
  END IF;
  v_balance := v_total - s.trade_in_value - v_received + v_refunded;

  UPDATE sales SET client_id = v_client, seller_id = v_seller, items_total = v_items_total, discount = v_discount, total = v_total, amount_received = v_received, balance = v_balance,
    sale_type = CASE WHEN _data ? 'sale_type' THEN nullif(left(btrim(_data->>'sale_type'), 120), '') ELSE sale_type END,
    channel = CASE WHEN _data ? 'channel' THEN nullif(left(btrim(_data->>'channel'), 120), '') ELSE channel END,
    delivery_type = CASE WHEN _data ? 'delivery_type' THEN nullif(left(btrim(_data->>'delivery_type'), 120), '') ELSE delivery_type END,
    internal_note = CASE WHEN _data ? 'internal_note' THEN nullif(left(btrim(_data->>'internal_note'), 2000), '') ELSE internal_note END,
    notes = CASE WHEN _data ? 'notes' THEN nullif(left(btrim(_data->>'notes'), 2000), '') ELSE notes END,
    edited_at = clock_timestamp(),
    receipt_snapshot = coalesce(receipt_snapshot, '{}'::jsonb) || jsonb_build_object(
      'client', (SELECT jsonb_build_object('name', c.name, 'document', c.document, 'whatsapp', c.whatsapp, 'email', c.email, 'address', c.address) FROM clients c WHERE c.id = v_client),
      'items', (SELECT jsonb_agg(z.row) FROM (
        SELECT jsonb_build_object('model', d.model, 'storage', d.storage, 'color', d.color, 'imei1', d.imei1, 'imei2', d.imei2, 'serial_number', d.serial_number, 'condition', d.condition, 'price', si.price, 'quantity', 1, 'unit_price', si.price, 'subtotal', si.price) AS row FROM sale_items si JOIN devices d ON d.id = si.device_id WHERE si.sale_id = s.id
        UNION ALL SELECT jsonb_build_object('model', x.name, 'name', x.name, 'quantity', x.quantity, 'unit_price', x.unit_price, 'subtotal', x.subtotal, 'price', x.subtotal, 'kind', 'product') FROM sale_product_items x WHERE x.sale_id = s.id) z),
      'payments', (SELECT jsonb_agg(jsonb_build_object('method', sp.method, 'amount', sp.amount, 'installments', sp.installments)) FROM sale_payments sp WHERE sp.sale_id = s.id))
   WHERE id = s.id;
  INSERT INTO sale_events (sale_id, store_id, event, detail) VALUES (s.id, s.store_id, CASE WHEN _mode = 'troca' THEN 'troca' ELSE 'editada' END,
    jsonb_strip_nulls(jsonb_build_object('reason', v_reason, 'total', v_total, 'received', v_received - v_refunded, 'balance', v_balance, 'refund', CASE WHEN v_excess > 0 THEN v_excess END, 'damaged', _data->'damaged')) || jsonb_build_object('previous', v_prev));
  RETURN jsonb_build_object('total', v_total, 'balance', v_balance, 'refund', greatest(v_excess, 0));
END $$;

CREATE OR REPLACE FUNCTION public.historical_sale_edit(_id uuid, _data jsonb, _mode text DEFAULT 'edicao') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  h historical_sales%ROWTYPE; it jsonb; r record; mv record; dv devices%ROWTYPE; ac accessories%ROWTYPE; c clients%ROWTYPE;
  v_kept uuid[]; v_price numeric(12,2); v_qty int; v_back int; v_take int; v_pos int; v_item uuid; v_acc uuid; v_note text; v_sold text;
  v_discount numeric(12,2); v_items_total numeric(12,2); v_cost numeric(12,2); v_dcost numeric(12,2) := 0; v_cost_ok boolean := true;
  v_bad boolean; v_to device_status; v_date date; v_warn jsonb := '[]'::jsonb; v_prev jsonb; v_reason text := nullif(left(btrim(coalesce(_data->>'reason','')), 500), '');
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF _mode NOT IN ('edicao','troca') THEN RAISE EXCEPTION 'Operação inválida.'; END IF;
  SELECT * INTO h FROM historical_sales WHERE id = _id FOR UPDATE;
  IF NOT FOUND OR NOT has_store_permission(h.store_id, 'manage_team') THEN RAISE EXCEPTION 'Venda não encontrada ou sem permissão para editar vendas importadas.'; END IF;
  IF NOT (_data ? 'version') OR h.edited_at IS DISTINCT FROM nullif(_data->>'version','')::timestamptz THEN
    RAISE EXCEPTION 'Esta venda foi alterada depois que você abriu a tela. Recarregue e tente de novo.'; END IF;
  IF _mode = 'troca' AND (v_reason IS NULL OR NOT _data ? 'items') THEN RAISE EXCEPTION 'Informe os itens e o motivo da troca ou devolução.'; END IF;
  v_date := CASE WHEN _data ? 'sold_on' THEN (_data->>'sold_on')::date ELSE h.sold_on END;
  IF v_date IS NULL OR v_date < date '2000-01-01' OR v_date > (now() AT TIME ZONE 'America/Sao_Paulo')::date THEN RAISE EXCEPTION 'Data da venda inválida.'; END IF;
  IF nullif(_data->>'client_id','') IS NOT NULL THEN
    SELECT * INTO c FROM clients WHERE id = (_data->>'client_id')::uuid AND store_id = h.store_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Cliente não encontrado nesta loja.'; END IF;
  END IF;
  v_prev := to_jsonb(h) - 'store_id' - 'import_id' - 'fingerprint' - 'client_phone_key' || jsonb_build_object('items',
    (SELECT jsonb_agg(jsonb_build_object('description', i.description, 'quantity', i.quantity, 'unit_price', i.unit_price) ORDER BY i.position) FROM historical_sale_items i WHERE i.historical_sale_id = h.id));
  v_note := CASE WHEN _mode = 'troca' THEN 'Troca/devolução' ELSE 'Edição' END || format(' da venda %s do Mercado Phone', coalesce(h.source_sale_id, 'importada'));
  v_sold := format('Vendido no Mercado Phone (venda %s, %s)', coalesce(h.source_sale_id, 'importada'), to_char(v_date, 'DD/MM/YYYY'));
  v_discount := CASE WHEN _data ? 'discount' THEN coalesce(nullif(_data->>'discount','')::numeric(12,2), 0) ELSE h.discount END;

  IF _data ? 'items' THEN
    IF jsonb_typeof(_data->'items') <> 'array' OR jsonb_array_length(_data->'items') NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'A venda precisa de ao menos um item. Para desfazer tudo, use Cancelar venda.'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(_data->'items') x WHERE num_nonnulls(x->>'id', x->>'device_id', x->>'accessory_id') <> 1
         OR coalesce(x->>'quantity','') !~ '^[1-9][0-9]{0,2}$' OR (x->>'price') IS NULL OR (x->>'price')::numeric < 0) THEN RAISE EXCEPTION 'Item com quantidade ou preço inválido.'; END IF;
    SELECT coalesce(array_agg((x->>'id')::uuid) FILTER (WHERE x->>'id' IS NOT NULL), '{}') INTO v_kept FROM jsonb_array_elements(_data->'items') x;
    IF cardinality(v_kept) <> (SELECT count(*) FROM historical_sale_items WHERE historical_sale_id = h.id AND id = ANY(v_kept)) THEN RAISE EXCEPTION 'Item não pertence a esta venda.'; END IF;
    FOR r IN SELECT * FROM historical_sale_items WHERE historical_sale_id = h.id ORDER BY position LOOP
      SELECT x INTO it FROM jsonb_array_elements(_data->'items') x WHERE x->>'id' = r.id::text;
      v_qty := CASE WHEN FOUND THEN (it->>'quantity')::int ELSE 0 END;
      IF r.device_id IS NOT NULL AND v_qty > 1 THEN RAISE EXCEPTION 'Aparelhos são vendidos por unidade.'; END IF;
      v_bad := coalesce(_data->'damaged', '[]'::jsonb) ? r.id::text;
      IF v_qty <> r.quantity THEN
        SELECT unit_cost INTO v_cost FROM historical_sale_item_costs WHERE item_id = r.id;
        IF FOUND THEN v_dcost := v_dcost + v_cost * (v_qty - r.quantity); ELSE v_cost_ok := false; END IF;
      END IF;
      IF h.stock_applied_at IS NOT NULL AND v_qty <> r.quantity THEN
        IF r.device_id IS NOT NULL THEN
          v_to := CASE WHEN v_bad OR _data->>'return_to' = 'em_assistencia' THEN 'em_assistencia' ELSE 'disponivel' END;
          IF NOT sale_device_back(r.device_id, v_to, v_note, true) THEN v_warn := v_warn || jsonb_build_array(left(r.description, 80) || ': o estoque deste aparelho não mudou, confira.'); END IF;
        ELSE
          v_acc := coalesce(r.accessory_id, (SELECT a.id FROM accessories a WHERE a.store_id = h.store_id AND a.external_ref = 'mp:' || substring(r.description FROM 'Id: ?(\d+)') LIMIT 1));
          SELECT * INTO ac FROM accessories WHERE id = v_acc FOR UPDATE;
          IF ac.id IS NULL THEN v_warn := v_warn || jsonb_build_array(left(r.description, 80) || ': produto não encontrado no estoque.');
          ELSIF v_qty > r.quantity THEN
            v_take := v_qty - r.quantity;
            IF ac.archived OR v_take > ac.quantity THEN RAISE EXCEPTION 'Quantidade acima do saldo disponível para % (saldo: %).', ac.name, ac.quantity; END IF;
            PERFORM set_config('product.reason', v_sold, true); PERFORM set_config('product.sale_id', '', true);
            UPDATE accessories SET quantity = quantity - v_take WHERE id = ac.id;
            PERFORM set_config('product.reason', '', true);
            INSERT INTO historical_sale_stock_moves (historical_sale_id, store_id, accessory_id, quantity) VALUES (h.id, h.store_id, ac.id, v_take);
          ELSE
            -- Só volta o que esta venda realmente baixou.
            v_back := 0; v_take := r.quantity - v_qty;
            FOR mv IN SELECT * FROM historical_sale_stock_moves WHERE historical_sale_id = h.id AND accessory_id = ac.id ORDER BY created_at DESC FOR UPDATE LOOP
              EXIT WHEN v_take = 0;
              IF mv.quantity <= v_take THEN DELETE FROM historical_sale_stock_moves WHERE id = mv.id; v_back := v_back + mv.quantity; v_take := v_take - mv.quantity;
              ELSE UPDATE historical_sale_stock_moves SET quantity = quantity - v_take WHERE id = mv.id; v_back := v_back + v_take; v_take := 0; END IF;
            END LOOP;
            IF v_back > 0 AND NOT v_bad THEN
              PERFORM set_config('product.reason', v_note, true); PERFORM set_config('product.sale_id', '', true);
              UPDATE accessories SET quantity = quantity + v_back WHERE id = ac.id;
              PERFORM set_config('product.reason', '', true);
            END IF;
          END IF;
        END IF;
      END IF;
      IF v_qty = 0 THEN DELETE FROM historical_sale_items WHERE id = r.id;
      ELSE UPDATE historical_sale_items SET quantity = v_qty, unit_price = (it->>'price')::numeric(12,2) WHERE id = r.id; END IF;
    END LOOP;
    SELECT coalesce(max(position), 0) INTO v_pos FROM historical_sale_items WHERE historical_sale_id = h.id;
    FOR it IN SELECT x FROM jsonb_array_elements(_data->'items') x WHERE x->>'id' IS NULL ORDER BY coalesce(x->>'device_id', x->>'accessory_id') LOOP
      v_pos := v_pos + 1; v_price := (it->>'price')::numeric(12,2); v_qty := (it->>'quantity')::int; v_cost := NULL;
      IF it->>'device_id' IS NOT NULL THEN
        IF v_qty <> 1 THEN RAISE EXCEPTION 'Aparelhos são vendidos por unidade.'; END IF;
        SELECT * INTO dv FROM devices WHERE id = (it->>'device_id')::uuid AND store_id = h.store_id FOR UPDATE;
        IF NOT FOUND OR dv.status <> 'disponivel' OR dv.archived_at IS NOT NULL THEN RAISE EXCEPTION 'O aparelho escolhido não está disponível.'; END IF;
        INSERT INTO historical_sale_items (store_id, historical_sale_id, position, source_lines, kind, description, imei, condition, battery_health, quantity, unit_price, device_id)
        VALUES (h.store_id, h.id, v_pos, '{}', 'aparelho', left(concat_ws(' - ', concat_ws(' ', dv.model, dv.storage, dv.color), 'IMEI: ' || dv.imei1, 'Id: ' || substring(dv.external_ref FROM '^mp:(\d+)$')), 300),
          CASE WHEN dv.imei1 ~ '^\d{15}$' THEN dv.imei1 END, dv.condition::text, dv.battery_health, 1, v_price, dv.id) RETURNING id INTO v_item;
        IF h.stock_applied_at IS NOT NULL THEN
          UPDATE devices SET status = 'vendido', sale_price = coalesce(nullif(v_price, 0), sale_price) WHERE id = dv.id;
          UPDATE device_movements SET note = v_sold WHERE device_id = dv.id AND to_status = 'vendido' AND note IS NULL;
        END IF;
        SELECT total_cost INTO v_cost FROM device_costs WHERE device_id = dv.id;
      ELSE
        SELECT * INTO ac FROM accessories WHERE id = (it->>'accessory_id')::uuid AND store_id = h.store_id FOR UPDATE;
        IF NOT FOUND OR ac.archived THEN RAISE EXCEPTION 'Produto não encontrado nesta loja.'; END IF;
        IF v_qty > ac.quantity THEN RAISE EXCEPTION 'Quantidade acima do saldo disponível para % (saldo: %).', ac.name, ac.quantity; END IF;
        INSERT INTO historical_sale_items (store_id, historical_sale_id, position, source_lines, kind, product_type, description, quantity, unit_price, accessory_id)
        VALUES (h.store_id, h.id, v_pos, '{}', 'produto', ac.category, left(concat_ws(' - ', ac.name, 'Id: ' || substring(ac.external_ref FROM '^mp:(\d+)$')), 300), v_qty, v_price, ac.id) RETURNING id INTO v_item;
        IF h.stock_applied_at IS NOT NULL THEN
          PERFORM set_config('product.reason', v_sold, true); PERFORM set_config('product.sale_id', '', true);
          UPDATE accessories SET quantity = quantity - v_qty WHERE id = ac.id;
          PERFORM set_config('product.reason', '', true);
          INSERT INTO historical_sale_stock_moves (historical_sale_id, store_id, accessory_id, quantity) VALUES (h.id, h.store_id, ac.id, v_qty);
        END IF;
        SELECT unit_cost INTO v_cost FROM accessory_costs WHERE accessory_id = ac.id;
      END IF;
      IF v_cost IS NULL THEN v_cost_ok := false;
      ELSE INSERT INTO historical_sale_item_costs (item_id, store_id, unit_cost) VALUES (v_item, h.store_id, v_cost); v_dcost := v_dcost + v_cost * v_qty; END IF;
    END LOOP;
  END IF;
  SELECT coalesce(sum(unit_price * quantity), 0) INTO v_items_total FROM historical_sale_items WHERE historical_sale_id = h.id;
  IF v_discount < 0 OR v_discount > v_items_total THEN RAISE EXCEPTION 'Desconto inválido.'; END IF;

  UPDATE historical_sales SET sold_on = v_date, items_total = v_items_total, discount = v_discount, total = v_items_total - v_discount, edited_at = clock_timestamp(),
    client_id = CASE WHEN _data ? 'client_id' THEN c.id ELSE client_id END,
    client_name = CASE WHEN c.id IS NOT NULL THEN left(c.name, 200) WHEN _data ? 'client_name' THEN coalesce(nullif(left(btrim(_data->>'client_name'), 200), ''), client_name) ELSE client_name END,
    seller_name = CASE WHEN _data ? 'seller_name' THEN nullif(left(btrim(_data->>'seller_name'), 120), '') ELSE seller_name END,
    channel = CASE WHEN _data ? 'channel' THEN nullif(left(btrim(_data->>'channel'), 120), '') ELSE channel END,
    lead_source = CASE WHEN _data ? 'lead_source' THEN nullif(left(btrim(_data->>'lead_source'), 120), '') ELSE lead_source END,
    payment_method = CASE WHEN _data ? 'payment_method' THEN nullif(left(btrim(_data->>'payment_method'), 200), '') ELSE payment_method END
   WHERE id = h.id;
  UPDATE sale_history_imports SET imported_total = imported_total + (v_items_total - v_discount) - h.total WHERE id = h.import_id;
  -- Lucro informado: acompanha a diferença exata de total e custo; sem custo conhecido, deixa de valer (nunca estimado).
  IF v_items_total - v_discount <> h.total OR v_dcost <> 0 OR NOT v_cost_ok THEN
    IF v_cost_ok THEN UPDATE historical_sale_profits SET profit = profit + (v_items_total - v_discount - h.total) - v_dcost, updated_by = auth.uid(), updated_at = now() WHERE historical_sale_id = h.id;
    ELSE
      DELETE FROM historical_sale_profits WHERE historical_sale_id = h.id;
      IF FOUND THEN v_warn := v_warn || jsonb_build_array('O lucro informado foi retirado: há item sem custo. Informe o lucro de novo.'); END IF;
    END IF;
  END IF;
  INSERT INTO historical_sale_events (store_id, historical_sale_id, event, detail) VALUES (h.store_id, h.id, CASE WHEN _mode = 'troca' THEN 'troca' ELSE 'editada' END,
    jsonb_strip_nulls(jsonb_build_object('reason', v_reason, 'total', v_items_total - v_discount, 'damaged', _data->'damaged')) || jsonb_build_object('previous', v_prev));
  RETURN jsonb_build_object('total', v_items_total - v_discount, 'difference', v_items_total - v_discount - h.total, 'warnings', v_warn);
END $$;

CREATE OR REPLACE FUNCTION public.historical_sale_cancel(_id uuid, _reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE h historical_sales%ROWTYPE; v_reason text := nullif(left(btrim(coalesce(_reason, '')), 500), ''); v_items jsonb; v_res jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT * INTO h FROM historical_sales WHERE id = _id FOR UPDATE;
  IF NOT FOUND OR NOT has_store_permission(h.store_id, 'manage_team') THEN RAISE EXCEPTION 'Venda não encontrada ou sem permissão para cancelar vendas importadas.'; END IF;
  IF v_reason IS NULL THEN RAISE EXCEPTION 'Informe o motivo do cancelamento.'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('description', description, 'quantity', quantity, 'unit_price', unit_price) ORDER BY position), '[]'::jsonb) INTO v_items FROM historical_sale_items WHERE historical_sale_id = h.id;
  INSERT INTO historical_sales_cancelled (id, store_id, source_sale_id, sold_on, client_name, seller_name, lead_source, total, items, reason, cancelled_by)
  VALUES (h.id, h.store_id, h.source_sale_id, h.sold_on, h.client_name, h.seller_name, h.lead_source, h.total, v_items, v_reason, auth.uid());
  INSERT INTO historical_sale_events (store_id, historical_sale_id, event, detail) VALUES (h.store_id, h.id, 'cancelada', jsonb_build_object('reason', v_reason, 'total', h.total));
  v_res := historical_sale_delete(h.id);
  RETURN v_res;
END $$;

-- A sincronização automática trata a venda cancelada aqui como já conhecida (só esta condição muda na função em vigor).
DO $migration$
DECLARE d text := pg_get_functiondef('public.mp_auto_import_sale(uuid,bigint,jsonb)'::regprocedure);
  old_check constant text := 'IF EXISTS (SELECT 1 FROM historical_sales WHERE store_id = _store_id AND source_sale_id = _remote_id::text) THEN';
BEGIN
  IF position(old_check IN d) = 0 THEN RAISE EXCEPTION 'mp_auto_import_sale mudou: revise a 0081 antes de aplicar.'; END IF;
  EXECUTE replace(d, old_check, 'IF EXISTS (SELECT 1 FROM historical_sales WHERE store_id = _store_id AND source_sale_id = _remote_id::text)
     OR EXISTS (SELECT 1 FROM historical_sales_cancelled WHERE store_id = _store_id AND source_sale_id = _remote_id::text) THEN');
END $migration$;

REVOKE ALL ON FUNCTION public.sale_device_back(uuid, public.device_status, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sale_edit(uuid, jsonb, text), public.historical_sale_edit(uuid, jsonb, text), public.historical_sale_cancel(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sale_edit(uuid, jsonb, text), public.historical_sale_edit(uuid, jsonb, text), public.historical_sale_cancel(uuid, text) TO authenticated;

-- Arquivos e assinatura da venda: store-files/{loja}/sales/{venda}/… (leitura já é só de membros da loja).
CREATE OR REPLACE FUNCTION public.sale_files_ok(_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT split_part(_name, '/', 2) = 'sales' AND split_part(_name, '/', 4) <> '' AND split_part(_name, '/', 5) = ''
    AND (has_store_permission(safe_uuid(split_part(_name, '/', 1)), 'register_sales') OR has_store_permission(safe_uuid(split_part(_name, '/', 1)), 'manage_team'))
    AND (EXISTS (SELECT 1 FROM sales s WHERE s.id = safe_uuid(split_part(_name, '/', 3)) AND s.store_id = safe_uuid(split_part(_name, '/', 1)))
      OR EXISTS (SELECT 1 FROM historical_sales h WHERE h.id = safe_uuid(split_part(_name, '/', 3)) AND h.store_id = safe_uuid(split_part(_name, '/', 1))))
$$;
REVOKE ALL ON FUNCTION public.sale_files_ok(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sale_files_ok(text) TO authenticated;
CREATE POLICY "sale files upload" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'store-files' AND public.sale_files_ok(name));
CREATE POLICY "sale files delete" ON storage.objects FOR DELETE TO authenticated USING (bucket_id = 'store-files' AND public.sale_files_ok(name));
