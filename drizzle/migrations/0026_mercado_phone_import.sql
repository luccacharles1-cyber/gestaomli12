-- Mercado Phone → Gestão MLI: importação das vendas feitas no PDV do Mercado Phone.
-- O Mercado Phone é o dono do estoque dessas vendas: os itens vendidos lá são espelhados no Gestão
-- (aparelho pelo IMEI, produto pelo id do Mercado Phone) apenas para a venda, o recibo, o financeiro,
-- o CRM e os relatórios. A venda entra por uma função security definer (só o servidor chama), numa
-- única transação, idempotente por (loja, id da venda no Mercado Phone).

ALTER TABLE public.devices ADD COLUMN IF NOT EXISTS external_ref text;
ALTER TABLE public.accessories ADD COLUMN IF NOT EXISTS external_ref text;
CREATE UNIQUE INDEX IF NOT EXISTS devices_external_ref ON public.devices (store_id, external_ref) WHERE external_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS accessories_external_ref ON public.accessories (store_id, external_ref) WHERE external_ref IS NOT NULL;

-- Situação de cada venda remota (importada, com erro ou ignorada). Só o servidor grava.
CREATE TABLE public.mercado_phone_imports (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  remote_id bigint NOT NULL,
  sale_id uuid UNIQUE REFERENCES public.sales(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('importada','erro','ignorada')),
  remote_date timestamptz,
  remote_total numeric(12,2),
  client_name text,
  last_error text,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, remote_id),
  CHECK (status <> 'importada' OR sale_id IS NOT NULL)
);
GRANT SELECT ON public.mercado_phone_imports TO authenticated;
GRANT ALL ON public.mercado_phone_imports TO service_role;
ALTER TABLE public.mercado_phone_imports ENABLE ROW LEVEL SECURITY;
CREATE POLICY "members read mercado phone imports" ON public.mercado_phone_imports FOR SELECT TO authenticated
  USING (public.is_store_member(store_id));

-- Configuração e controle da importação por loja (data inicial e última execução).
CREATE TABLE public.mercado_phone_import_state (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  import_from date NOT NULL,
  last_run_at timestamptz,
  last_result jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.mercado_phone_import_state TO authenticated;
GRANT ALL ON public.mercado_phone_import_state TO service_role;
ALTER TABLE public.mercado_phone_import_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY "members read mercado phone import state" ON public.mercado_phone_import_state FOR SELECT TO authenticated
  USING (public.is_store_member(store_id));

-- Uma execução por vez (e no máximo a cada _min_interval): devolve true se esta chamada pode importar.
CREATE OR REPLACE FUNCTION public.mercado_phone_import_claim(_store_id uuid, _min_interval interval)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH u AS (
    UPDATE mercado_phone_import_state SET last_run_at = now(), updated_at = now()
     WHERE store_id = _store_id AND (last_run_at IS NULL OR last_run_at < now() - _min_interval)
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u)
$$;
REVOKE ALL ON FUNCTION public.mercado_phone_import_claim(uuid, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mercado_phone_import_claim(uuid, interval) TO service_role;

/*
 _remote (montado pelo servidor a partir da API do Mercado Phone):
 { remote_id, sold_at, total, discount, notes,
   client: {name, document, phone, email} | null,
   items: [{kind: 'device'|'product', ref, name, imei1, imei2, serial, quantity, unit_price, cost}],
   payments: [{method, amount, installments}],
   trade_in: {ref, model, imei1, imei2, value} | null }
*/
CREATE OR REPLACE FUNCTION public.import_mercado_phone_sale(_store_id uuid, _actor uuid, _remote jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  _remote_id bigint := (_remote->>'remote_id')::bigint;
  _token text := 'mercadophone:' || (_remote->>'remote_id');
  _sale_id uuid; _client_id uuid; _receipt int;
  _sold_at timestamptz := COALESCE((_remote->>'sold_at')::timestamptz, now());
  _items_total numeric(12,2) := 0; _received numeric(12,2) := 0; _trade_val numeric(12,2) := 0;
  _discount numeric(12,2) := COALESCE((_remote->>'discount')::numeric, 0);
  _total numeric(12,2) := (_remote->>'total')::numeric(12,2);
  _it jsonb; _pay jsonb; _dev_id uuid; _dev public.devices%ROWTYPE; _acc_id uuid; _trade_id uuid;
  _c jsonb := _remote->'client'; _doc text; _pkey text; _n int;
BEGIN
  IF _remote_id IS NULL OR _total IS NULL OR _total < 0 THEN RAISE EXCEPTION 'Venda do Mercado Phone inválida.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM store_members m WHERE m.store_id = _store_id AND m.user_id = _actor AND (m.role = 'owner' OR m.can_register_sales)) THEN
    RAISE EXCEPTION 'Usuário sem permissão para registrar vendas nesta loja.'; END IF;
  IF NOT public.store_access_ok(_store_id) THEN RAISE EXCEPTION 'Acesso da loja suspenso.'; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;            -- numeração e reimportações em série
  SELECT id INTO _sale_id FROM sales WHERE store_id = _store_id AND client_token = _token;
  IF FOUND THEN RETURN _sale_id; END IF;                             -- idempotente
  IF jsonb_array_length(COALESCE(_remote->'items', '[]')) = 0 THEN RAISE EXCEPTION 'Venda sem itens.'; END IF;

  -- Cliente: mesmo CPF/CNPJ ou o mesmo WhatsApp (55 + DDD + 8 dígitos) nesta loja; senão, cadastra.
  IF _c IS NOT NULL AND length(trim(COALESCE(_c->>'name', ''))) > 0 THEN
    _doc := NULLIF(regexp_replace(COALESCE(_c->>'document', ''), '\D', '', 'g'), '');
    _pkey := public.wa_phone_key(_c->>'phone');
    IF _doc IS NOT NULL THEN
      SELECT id INTO _client_id FROM clients WHERE store_id = _store_id AND regexp_replace(COALESCE(document, ''), '\D', '', 'g') = _doc ORDER BY created_at LIMIT 1;
    END IF;
    IF _client_id IS NULL AND _pkey IS NOT NULL THEN
      SELECT count(*) INTO _n FROM clients WHERE store_id = _store_id AND public.wa_phone_key(whatsapp) = _pkey;
      IF _n = 1 THEN SELECT id INTO _client_id FROM clients WHERE store_id = _store_id AND public.wa_phone_key(whatsapp) = _pkey; END IF;
    END IF;
    IF _client_id IS NULL THEN
      INSERT INTO clients (store_id, name, document, whatsapp, email, origin, created_by)
      VALUES (_store_id, trim(_c->>'name'), NULLIF(_c->>'document', ''), NULLIF(_c->>'phone', ''), NULLIF(_c->>'email', ''), 'Mercado Phone', _actor)
      RETURNING id INTO _client_id;
    END IF;
  END IF;

  FOR _it IN SELECT * FROM jsonb_array_elements(_remote->'items') LOOP
    _items_total := _items_total + (_it->>'unit_price')::numeric(12,2) * COALESCE((_it->>'quantity')::int, 1);
  END LOOP;
  FOR _pay IN SELECT * FROM jsonb_array_elements(COALESCE(_remote->'payments', '[]')) LOOP
    IF (_pay->>'amount')::numeric <= 0 THEN RAISE EXCEPTION 'Pagamento com valor inválido.'; END IF;
    _received := _received + (_pay->>'amount')::numeric(12,2);
  END LOOP;
  IF _remote->'trade_in' IS NOT NULL AND jsonb_typeof(_remote->'trade_in') = 'object' THEN
    _trade_val := (_remote->'trade_in'->>'value')::numeric(12,2);
    IF _trade_val IS NULL OR _trade_val <= 0 THEN RAISE EXCEPTION 'Valor do aparelho na troca inválido.'; END IF;
  END IF;
  IF _items_total - _discount <> _total THEN RAISE EXCEPTION 'Total da venda (%) diferente de itens (%) menos desconto (%).', _total, _items_total, _discount; END IF;
  IF _received + _trade_val > _total THEN RAISE EXCEPTION 'Pagamentos e troca (%) maiores que o total (%).', _received + _trade_val, _total; END IF;

  UPDATE stores SET receipt_seq = receipt_seq + 1 WHERE id = _store_id RETURNING receipt_seq INTO _receipt;
  INSERT INTO sales (store_id, client_id, seller_id, status, items_total, discount, trade_in_value, total, amount_received, balance, receipt_number, notes, client_token, created_by, created_at)
  VALUES (_store_id, _client_id, _actor, 'concluida', _items_total, _discount, _trade_val, _total, _received, _total - _trade_val - _received, _receipt, _remote->>'notes', _token, _actor, _sold_at)
  RETURNING id INTO _sale_id;

  FOR _it IN SELECT * FROM jsonb_array_elements(_remote->'items') LOOP
    IF _it->>'kind' = 'device' THEN
      _dev_id := NULL;
      SELECT d.* INTO _dev FROM devices d WHERE d.store_id = _store_id AND (d.external_ref = _it->>'ref'
        OR d.id IN (SELECT device_id FROM device_imeis WHERE store_id = _store_id AND imei IN (_it->>'imei1', _it->>'imei2'))) LIMIT 1 FOR UPDATE;
      IF FOUND THEN
        IF _dev.status NOT IN ('disponivel','reservado','em_conferencia','em_transito') THEN
          RAISE EXCEPTION 'O aparelho % (IMEI final %) já consta como % no Gestão MLI.', _dev.model, right(COALESCE(_dev.imei1, ''), 4), _dev.status; END IF;
        _dev_id := _dev.id;
        UPDATE devices SET status = 'vendido', sale_price = (_it->>'unit_price')::numeric(12,2), external_ref = COALESCE(external_ref, _it->>'ref') WHERE id = _dev_id;
      ELSE
        INSERT INTO devices (store_id, model, imei1, imei2, serial_number, status, sale_price, origin_name, notes, external_ref, created_by, acquired_at)
        VALUES (_store_id, COALESCE(NULLIF(_it->>'name', ''), 'Aparelho'), NULLIF(_it->>'imei1', ''), NULLIF(_it->>'imei2', ''), NULLIF(_it->>'serial', ''),
                'vendido', (_it->>'unit_price')::numeric(12,2), 'Mercado Phone', 'Espelhado do estoque do Mercado Phone na importação da venda.', _it->>'ref', _actor, _sold_at::date)
        RETURNING id INTO _dev_id;
        IF COALESCE((_it->>'cost')::numeric, 0) > 0 THEN
          INSERT INTO device_costs (device_id, store_id, purchase_cost) VALUES (_dev_id, _store_id, (_it->>'cost')::numeric(12,2)) ON CONFLICT (device_id) DO NOTHING;
        END IF;
      END IF;
      INSERT INTO sale_items (sale_id, store_id, device_id, price) VALUES (_sale_id, _store_id, _dev_id, (_it->>'unit_price')::numeric(12,2));
    ELSE
      SELECT id INTO _acc_id FROM accessories WHERE store_id = _store_id AND external_ref = _it->>'ref';
      IF NOT FOUND THEN
        -- Espelho com saldo 0: o saldo real continua no Mercado Phone.
        INSERT INTO accessories (store_id, name, quantity, sale_price, description, external_ref)
        VALUES (_store_id, COALESCE(NULLIF(_it->>'name', ''), 'Produto'), 0, (_it->>'unit_price')::numeric(12,2), 'Produto do Mercado Phone (saldo controlado lá).', _it->>'ref')
        RETURNING id INTO _acc_id;
      END IF;
      INSERT INTO sale_product_items (sale_id, store_id, accessory_id, name, quantity, unit_price)
      VALUES (_sale_id, _store_id, _acc_id, COALESCE(NULLIF(_it->>'name', ''), 'Produto'), COALESCE((_it->>'quantity')::int, 1), (_it->>'unit_price')::numeric(12,2))
      ON CONFLICT (sale_id, accessory_id) DO UPDATE SET quantity = sale_product_items.quantity + EXCLUDED.quantity;
    END IF;
  END LOOP;

  -- Pagamentos: o gatilho sale_payment_to_finance gera o financeiro na data da venda (cartão vira recebível).
  FOR _pay IN SELECT * FROM jsonb_array_elements(COALESCE(_remote->'payments', '[]')) LOOP
    INSERT INTO sale_payments (sale_id, store_id, method, amount, installments)
    VALUES (_sale_id, _store_id, (_pay->>'method')::public.payment_method, (_pay->>'amount')::numeric(12,2), NULLIF(_pay->>'installments', '')::int);
  END LOOP;

  IF _trade_val > 0 THEN
    SELECT d.id INTO _trade_id FROM devices d WHERE d.store_id = _store_id AND (d.external_ref = _remote->'trade_in'->>'ref'
      OR d.id IN (SELECT device_id FROM device_imeis WHERE store_id = _store_id AND imei IN (_remote->'trade_in'->>'imei1', _remote->'trade_in'->>'imei2'))) LIMIT 1;
    IF _trade_id IS NULL THEN
      INSERT INTO devices (store_id, model, imei1, imei2, status, origin_name, notes, external_ref, created_by, acquired_at)
      VALUES (_store_id, COALESCE(NULLIF(_remote->'trade_in'->>'model', ''), 'Aparelho recebido na troca'), NULLIF(_remote->'trade_in'->>'imei1', ''), NULLIF(_remote->'trade_in'->>'imei2', ''),
              'em_conferencia', 'Troca - Mercado Phone', 'Recebido na troca de uma venda do Mercado Phone.', NULLIF(_remote->'trade_in'->>'ref', ''), _actor, _sold_at::date)
      RETURNING id INTO _trade_id;
      INSERT INTO device_costs (device_id, store_id, purchase_cost) VALUES (_trade_id, _store_id, _trade_val) ON CONFLICT (device_id) DO NOTHING;
    END IF;
    INSERT INTO sale_trade_ins (sale_id, store_id, device_id, agreed_value) VALUES (_sale_id, _store_id, _trade_id, _trade_val);
  END IF;

  UPDATE sales s SET receipt_snapshot = jsonb_build_object(
    'store', (SELECT jsonb_build_object('name', st.name, 'legal_name', st.legal_name, 'document', st.document, 'phone', st.phone, 'email', st.email, 'address', st.address, 'warranty_text', st.warranty_text) FROM stores st WHERE st.id = _store_id),
    'client', (SELECT jsonb_build_object('name', c.name, 'document', c.document, 'whatsapp', c.whatsapp, 'email', c.email, 'address', c.address) FROM clients c WHERE c.id = _client_id),
    'items', (SELECT jsonb_agg(row) FROM (
      SELECT jsonb_build_object('model', d.model, 'storage', d.storage, 'color', d.color, 'imei1', d.imei1, 'imei2', d.imei2, 'serial_number', d.serial_number, 'condition', d.condition, 'price', si.price, 'quantity', 1, 'unit_price', si.price, 'subtotal', si.price) AS row FROM sale_items si JOIN devices d ON d.id = si.device_id WHERE si.sale_id = _sale_id
      UNION ALL SELECT jsonb_build_object('model', p.name, 'name', p.name, 'quantity', p.quantity, 'unit_price', p.unit_price, 'subtotal', p.subtotal, 'price', p.subtotal, 'kind', 'product') FROM sale_product_items p WHERE p.sale_id = _sale_id) rows),
    'trade_in', CASE WHEN _trade_id IS NOT NULL THEN (SELECT jsonb_build_object('model', d.model, 'storage', d.storage, 'color', d.color, 'imei1', d.imei1, 'imei2', d.imei2, 'condition', d.condition, 'agreed_value', _trade_val) FROM devices d WHERE d.id = _trade_id) END,
    'payments', (SELECT jsonb_agg(jsonb_build_object('method', p.method, 'amount', p.amount, 'installments', p.installments)) FROM sale_payments p WHERE p.sale_id = _sale_id)) WHERE s.id = _sale_id;

  INSERT INTO sale_events (sale_id, store_id, actor, event, detail)
  VALUES (_sale_id, _store_id, _actor, 'concluida', jsonb_build_object('total', _total, 'received', _received, 'trade_in', _trade_val, 'origem', 'mercado_phone', 'mercado_phone_id', _remote_id));
  INSERT INTO mercado_phone_imports (store_id, remote_id, sale_id, status, remote_date, remote_total, client_name, last_error, attempts, updated_at)
  VALUES (_store_id, _remote_id, _sale_id, 'importada', _sold_at, _total, _c->>'name', NULL, 1, now())
  ON CONFLICT (store_id, remote_id) DO UPDATE SET sale_id = EXCLUDED.sale_id, status = 'importada', last_error = NULL,
    attempts = mercado_phone_imports.attempts + 1, updated_at = now();
  RETURN _sale_id;
END $$;
REVOKE ALL ON FUNCTION public.import_mercado_phone_sale(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.import_mercado_phone_sale(uuid, uuid, jsonb) TO service_role;
