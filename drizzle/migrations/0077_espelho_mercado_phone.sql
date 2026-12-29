-- Espelho do Mercado Phone: com `mercado_phone_import_state.mirror` ligado, as vendas e o estoque da loja
-- seguem o Mercado Phone. Nasce DESLIGADO: enquanto estiver, nada muda.
--   mp_mirror_sale          grava/atualiza uma venda pelo número do Mercado Phone (uma só linha por número);
--   mp_mirror_remove_missing tira as vendas canceladas/excluídas lá, com cópia em mercado_phone_mirror_removed;
--   mp_mirror_stock         iguala aparelhos e acessórios à leitura completa do estoque de lá.
-- Só o servidor (service_role) chama. O estoque NÃO é descontado por venda: vem sempre da leitura completa.

ALTER TABLE public.mercado_phone_import_state ADD COLUMN mirror boolean NOT NULL DEFAULT false;
ALTER TABLE public.historical_sales ADD COLUMN mirror_hash text;

-- Cópia integral do que o espelho removeu ou substituiu (só o servidor lê e grava).
CREATE TABLE public.mercado_phone_mirror_removed (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  source_sale_id text,
  reason text NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mercado_phone_mirror_removed ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mercado_phone_mirror_removed FROM anon, authenticated;
GRANT ALL ON public.mercado_phone_mirror_removed TO service_role;

CREATE FUNCTION public.mp_mirror_snapshot_sale(_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT to_jsonb(h) || jsonb_build_object(
    'items', (SELECT coalesce(jsonb_agg(to_jsonb(i) || jsonb_build_object('unit_cost', c.unit_cost) ORDER BY i.position), '[]')
                FROM historical_sale_items i LEFT JOIN historical_sale_item_costs c ON c.item_id = i.id WHERE i.historical_sale_id = h.id),
    'profit', (SELECT to_jsonb(p) FROM historical_sale_profits p WHERE p.historical_sale_id = h.id))
  FROM historical_sales h WHERE h.id = _id
$$;

CREATE FUNCTION public.mp_mirror_sale(_store_id uuid, _sale jsonb, _hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  _num text := _sale->>'remote_id'; _date date := (_sale->>'sold_on')::date;
  _total numeric(12,2) := (_sale->>'total')::numeric(12,2);
  _name text := coalesce(nullif(left(btrim(regexp_replace(coalesce(_sale->>'client_name', ''), '\s+', ' ', 'g')), 200), ''), 'Consumidor final');
  _phone text := nullif(btrim(_sale->>'client_phone'), ''); _pkey text := wa_phone_key(_sale->>'client_phone');
  _imeis text[] := sale_history_imeis(_sale);
  _owner uuid; _h historical_sales%ROWTYPE; _old jsonb; _items numeric(12,2); _disc numeric(12,2); _status text;
  _client uuid; _n int; _imp uuid; _pdv uuid; _fp text; _it jsonb; _prev jsonb; _iid uuid; _pos int := 0; _cost numeric(12,2); _ref text;
BEGIN
  IF coalesce(_num, '') !~ '^\d{1,18}$' OR _date IS NULL OR _total IS NULL OR _total < 0 THEN RAISE EXCEPTION 'Venda do Mercado Phone inválida.'; END IF;
  IF jsonb_typeof(_sale->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(_sale->'items') NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Venda % sem itens.', _num; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM mercado_phone_import_state WHERE store_id = _store_id AND mirror) THEN RAISE EXCEPTION 'Espelho desligado nesta loja.'; END IF;
  SELECT user_id INTO _owner FROM store_members WHERE store_id = _store_id AND role = 'owner' ORDER BY created_at LIMIT 1;
  IF _owner IS NULL THEN RAISE EXCEPTION 'Loja sem dono.'; END IF;

  -- Mesma venda: pelo número; senão, uma do histórico sem número (planilha/PDF) do mesmo dia, pelo IMEI ou por cliente + total.
  SELECT * INTO _h FROM historical_sales WHERE store_id = _store_id AND source_sale_id = _num FOR UPDATE;
  IF NOT FOUND THEN
    SELECT h.* INTO _h FROM historical_sales h WHERE h.store_id = _store_id AND h.source_sale_id IS NULL AND h.sold_on = _date
      AND (EXISTS (SELECT 1 FROM historical_sale_items i WHERE i.historical_sale_id = h.id AND i.imei = ANY(_imeis))
        OR (h.total = _total AND upper(btrim(h.client_name)) = upper(_name)
            AND NOT EXISTS (SELECT 1 FROM historical_sale_items i WHERE i.historical_sale_id = h.id AND i.imei <> ALL(_imeis))))
      ORDER BY EXISTS (SELECT 1 FROM historical_sale_items i WHERE i.historical_sale_id = h.id AND i.imei = ANY(_imeis)) DESC, h.created_at LIMIT 1 FOR UPDATE;
  END IF;
  SELECT m.sale_id INTO _pdv FROM mercado_phone_imports m JOIN sales s ON s.id = m.sale_id
   WHERE m.store_id = _store_id AND m.remote_id = _num::bigint AND s.status = 'concluida';

  SELECT coalesce(sum((i->>'unit_price')::numeric(12,2) * coalesce((i->>'quantity')::int, 1)), 0) INTO _items FROM jsonb_array_elements(_sale->'items') i;
  _disc := greatest(_items - _total, 0);   -- total maior que os itens (acréscimo lá): vale o total

  IF _pkey IS NOT NULL THEN
    SELECT count(*), (array_agg(id))[1] INTO _n, _client FROM clients WHERE store_id = _store_id AND wa_phone_key(whatsapp) = _pkey;
    IF _n > 1 THEN _client := NULL;
    ELSIF _n = 0 AND _h.id IS NULL AND length(regexp_replace(_phone, '\D', '', 'g')) >= 10 THEN
      INSERT INTO clients (store_id, name, whatsapp, origin, created_by) VALUES (_store_id, _name, _phone, 'Mercado Phone', _owner) RETURNING id INTO _client;
    END IF;
  END IF;

  IF _h.id IS NULL THEN
    _status := 'criada';
    _fp := sale_history_fingerprint(_sale);
    IF EXISTS (SELECT 1 FROM historical_sales WHERE store_id = _store_id AND fingerprint = _fp) THEN _fp := md5('mp:' || _num); END IF;
    -- `mp-api-` avisa a venda do dia; uma venda que já estava no PDV não avisa de novo.
    INSERT INTO sale_history_imports (store_id, source, file_name, file_sha256, sheet_total, sales_in_file, imported, imported_total, client_token, created_by, file_kind)
    VALUES (_store_id, 'mercado_phone', 'Mercado Phone (espelho) ' || _num, encode(sha256(convert_to('mp-espelho-' || _num, 'UTF8')), 'hex'), _total, 1, 1, _total,
            CASE WHEN _pdv IS NULL THEN 'mp-api-e-' ELSE 'mp-espelho-' END || _num || '-' || left(gen_random_uuid()::text, 8), _owner, 'pdf') RETURNING id INTO _imp;
    INSERT INTO historical_sales (store_id, import_id, source, source_sale_id, fingerprint, sold_on, client_name, client_phone_key, client_id, seller_name,
      payment_method, items_total, discount, total, stock_applied_at, mirror_hash)
    VALUES (_store_id, _imp, 'mercado_phone', _num, _fp, _date, _name, _pkey, _client, nullif(left(btrim(coalesce(_sale->>'seller_name', '')), 120), ''),
      nullif(left(btrim(coalesce(_sale->>'payment_method', '')), 200), ''), _total + _disc, _disc, _total, now(), _hash) RETURNING * INTO _h;
  ELSE
    _status := 'atualizada';
    _old := mp_mirror_snapshot_sale(_h.id);
    IF _h.mirror_hash IS NULL OR _h.total <> _total THEN
      INSERT INTO mercado_phone_mirror_removed (store_id, source_sale_id, reason, data) VALUES (_store_id, _num, 'Substituída pela versão do Mercado Phone', _old);
    END IF;
    IF _h.total <> _total THEN DELETE FROM historical_sale_profits WHERE historical_sale_id = _h.id; END IF; -- lucro informado era do valor antigo
    UPDATE historical_sales SET source_sale_id = _num, sold_on = _date, client_name = _name, client_phone_key = coalesce(_pkey, client_phone_key),
      client_id = coalesce(_client, client_id), seller_name = coalesce(nullif(left(btrim(coalesce(_sale->>'seller_name', '')), 120), ''), seller_name),
      payment_method = coalesce(nullif(left(btrim(coalesce(_sale->>'payment_method', '')), 200), ''), payment_method),
      items_total = _total + _disc, discount = _disc, total = _total, stock_applied_at = coalesce(stock_applied_at, now()), mirror_hash = _hash
     WHERE id = _h.id;
    UPDATE sale_history_imports SET imported_total = imported_total + _total - _h.total WHERE id = _h.import_id;
    DELETE FROM historical_sale_items WHERE historical_sale_id = _h.id;
  END IF;

  FOR _it IN SELECT value FROM jsonb_array_elements(_sale->'items') LOOP
    _pos := _pos + 1;
    _ref := 'mp:' || (_it->>'product_id');
    _prev := NULL;
    IF _old IS NOT NULL THEN  -- condição, bateria e custo que só a versão anterior tinha
      SELECT value INTO _prev FROM jsonb_array_elements(_old->'items')
       WHERE (nullif(_it->>'imei', '') IS NOT NULL AND value->>'imei' = _it->>'imei')
          OR (_it->>'product_id' IS NOT NULL AND value->>'description' ~ ('Id: ?' || (_it->>'product_id') || '($|\D)')) LIMIT 1;
    END IF;
    INSERT INTO historical_sale_items (store_id, historical_sale_id, position, kind, product_type, description, imei, condition, battery_health, quantity, unit_price, device_id)
    VALUES (_store_id, _h.id, _pos, _it->>'kind', nullif(left(btrim(coalesce(_it->>'product_type', '')), 60), ''), left(btrim(_it->>'description'), 300), nullif(_it->>'imei', ''),
      _prev->>'condition', (_prev->>'battery_health')::int, coalesce((_it->>'quantity')::int, 1), (_it->>'unit_price')::numeric(12,2),
      (SELECT d.id FROM devices d WHERE d.store_id = _store_id AND (d.external_ref = _ref OR (nullif(_it->>'imei', '') IS NOT NULL AND _it->>'imei' IN (d.imei1, d.imei2)))
        ORDER BY (d.external_ref = _ref) DESC NULLS LAST LIMIT 1))
    RETURNING id INTO _iid;
    _cost := coalesce(nullif(_it->>'unit_cost', '')::numeric(12,2), (_prev->>'unit_cost')::numeric(12,2),
      (SELECT c.unit_cost FROM accessories a JOIN accessory_costs c ON c.accessory_id = a.id WHERE a.store_id = _store_id AND a.external_ref = _ref));
    IF _cost IS NOT NULL THEN INSERT INTO historical_sale_item_costs (item_id, store_id, unit_cost) VALUES (_iid, _store_id, _cost); END IF;
  END LOOP;

  -- A mesma venda gravada antes como venda do PDV sai da contagem. O financeiro já lançado dela não é alterado.
  IF _pdv IS NOT NULL THEN
    UPDATE sales SET status = 'cancelada', cancelled_at = now(), cancelled_by = _owner,
      cancel_reason = 'Substituída pelo espelho do Mercado Phone (venda nº ' || _num || ')' WHERE id = _pdv;
    INSERT INTO sale_events (sale_id, store_id, actor, event, detail) VALUES (_pdv, _store_id, _owner, 'espelhada', jsonb_build_object('historical_sale_id', _h.id));
  END IF;
  RETURN jsonb_build_object('status', _status, 'id', _h.id, 'pdv', _pdv);
END $$;

-- _ids: TODAS as vendas concluídas do período lidas por completo. O que não está nelas foi cancelado ou excluído lá.
CREATE FUNCTION public.mp_mirror_remove_missing(_store_id uuid, _from date, _to date, _ids bigint[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _r record; _n int; _all int;
BEGIN
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM mercado_phone_import_state WHERE store_id = _store_id AND mirror AND import_from <= _from) THEN RAISE EXCEPTION 'Espelho desligado ou período fora do espelho.'; END IF;
  SELECT count(*) FILTER (WHERE source_sale_id::bigint <> ALL(coalesce(_ids, '{}'))), count(*) INTO _n, _all FROM historical_sales
   WHERE store_id = _store_id AND sold_on BETWEEN _from AND _to AND source_sale_id ~ '^\d{1,18}$';
  IF _n > greatest(3, _all / 10) THEN
    RAISE EXCEPTION 'Mercado Phone devolveu % vendas a menos; nada foi removido por segurança.', _n; END IF;
  FOR _r IN SELECT id, import_id, total, source_sale_id FROM historical_sales WHERE store_id = _store_id AND sold_on BETWEEN _from AND _to
     AND source_sale_id ~ '^\d{1,18}$' AND source_sale_id::bigint <> ALL(coalesce(_ids, '{}')) LOOP
    INSERT INTO mercado_phone_mirror_removed (store_id, source_sale_id, reason, data)
    VALUES (_store_id, _r.source_sale_id, 'Cancelada ou excluída no Mercado Phone', mp_mirror_snapshot_sale(_r.id));
    UPDATE sale_history_imports SET imported = greatest(imported - 1, 0), imported_total = imported_total - _r.total WHERE id = _r.import_id;
    DELETE FROM historical_sales WHERE id = _r.id;
  END LOOP;
  RETURN _n;
END $$;

-- _items: leitura COMPLETA do estoque com saldo. Cada linha roda na própria subtransação; as com problema voltam em `problems`.
CREATE FUNCTION public.mp_mirror_stock(_store_id uuid, _items jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  _it jsonb; _d devices%ROWTYPE; _a accessories%ROWTYPE; _id uuid; _units int; _now int; _keep uuid[] := '{}'; _refs text[] := '{}'; _failed text[] := '{}';
  _created int := 0; _changed int := 0; _out int := 0; _adj int := 0; _problems jsonb := '[]'; _cost numeric(12,2); _sold boolean;
BEGIN
  IF jsonb_typeof(_items) IS DISTINCT FROM 'array' OR jsonb_array_length(_items) = 0 THEN RAISE EXCEPTION 'Estoque do Mercado Phone vazio; nada foi alterado.'; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM mercado_phone_import_state WHERE store_id = _store_id AND mirror) THEN RAISE EXCEPTION 'Espelho desligado nesta loja.'; END IF;
  SELECT coalesce(sum(greatest((i->>'quantity')::int, 0)), 0) INTO _units FROM jsonb_array_elements(_items) i;
  SELECT (SELECT coalesce(sum(quantity), 0) FROM accessories WHERE store_id = _store_id AND NOT archived)
       + (SELECT count(*) FROM devices WHERE store_id = _store_id AND archived_at IS NULL AND status IN ('em_transito','em_conferencia','disponivel','reservado','em_assistencia')) INTO _now;
  IF _now > 20 AND _units < _now / 2 THEN RAISE EXCEPTION 'Estoque do Mercado Phone veio com % unidades (aqui há %); nada foi alterado por segurança.', _units, _now; END IF;

  FOR _it IN SELECT value FROM jsonb_array_elements(_items) LOOP
    BEGIN
      _cost := nullif(_it->>'cost', '')::numeric(12,2); _id := NULL;
      IF _it->>'kind' = 'aparelho' THEN
        SELECT * INTO _d FROM devices d WHERE d.store_id = _store_id AND (d.external_ref = _it->>'ref'
            OR d.id IN (SELECT device_id FROM device_imeis WHERE store_id = _store_id AND imei IN (_it->>'imei1', _it->>'imei2'))
            OR (nullif(_it->>'serial', '') IS NOT NULL AND upper(d.serial_number) = upper(_it->>'serial')))
          ORDER BY (d.external_ref = _it->>'ref') DESC NULLS LAST LIMIT 1 FOR UPDATE;
        IF FOUND THEN
          _id := _d.id;
          UPDATE devices SET archived_at = NULL, archived_by = NULL, external_ref = _it->>'ref',
              status = CASE WHEN status IN ('disponivel','reservado','em_assistencia') THEN status ELSE 'disponivel' END,
              model = CASE WHEN external_ref IS NULL THEN _it->>'model' ELSE model END,
              imei1 = coalesce(imei1, nullif(_it->>'imei1', '')), imei2 = coalesce(imei2, nullif(_it->>'imei2', '')), serial_number = coalesce(serial_number, nullif(_it->>'serial', '')),
              storage = coalesce(storage, nullif(_it->>'storage', '')), color = coalesce(color, nullif(_it->>'color', '')),
              battery_health = coalesce((_it->>'battery')::int, battery_health), condition = coalesce((_it->>'condition')::device_condition, condition),
              sale_price = coalesce((_it->>'sale_price')::numeric(12,2), sale_price), acquired_at = coalesce(acquired_at, (_it->>'acquired_at')::date)
            WHERE id = _id AND (archived_at IS NOT NULL OR external_ref IS DISTINCT FROM _it->>'ref' OR status NOT IN ('disponivel','reservado','em_assistencia')
              OR (imei1 IS NULL AND nullif(_it->>'imei1', '') IS NOT NULL) OR (imei2 IS NULL AND nullif(_it->>'imei2', '') IS NOT NULL)
              OR (serial_number IS NULL AND nullif(_it->>'serial', '') IS NOT NULL)
              OR (storage IS NULL AND nullif(_it->>'storage', '') IS NOT NULL) OR (color IS NULL AND nullif(_it->>'color', '') IS NOT NULL)
              OR battery_health IS DISTINCT FROM coalesce((_it->>'battery')::int, battery_health) OR condition IS DISTINCT FROM coalesce((_it->>'condition')::device_condition, condition)
              OR sale_price IS DISTINCT FROM coalesce((_it->>'sale_price')::numeric(12,2), sale_price) OR (acquired_at IS NULL AND _it->>'acquired_at' IS NOT NULL));
          IF FOUND THEN _changed := _changed + 1; END IF;
          IF _d.status NOT IN ('disponivel','reservado','em_assistencia') THEN
            UPDATE device_movements SET note = 'Em estoque no Mercado Phone' WHERE device_id = _id AND to_status = 'disponivel' AND note IS NULL;
          END IF;
        ELSE
          INSERT INTO devices (store_id, model, storage, color, imei1, imei2, serial_number, condition, battery_health, status, sale_price, origin_name, external_ref, created_by, acquired_at)
          VALUES (_store_id, _it->>'model', nullif(_it->>'storage', ''), nullif(_it->>'color', ''), nullif(_it->>'imei1', ''), nullif(_it->>'imei2', ''), nullif(_it->>'serial', ''),
            coalesce((_it->>'condition')::device_condition, 'seminovo'), (_it->>'battery')::int, 'disponivel', (_it->>'sale_price')::numeric(12,2), 'Mercado Phone', _it->>'ref',
            (SELECT user_id FROM store_members WHERE store_id = _store_id AND role = 'owner' ORDER BY created_at LIMIT 1), (_it->>'acquired_at')::date) RETURNING id INTO _id;
          _created := _created + 1;
        END IF;
        IF _cost IS NOT NULL THEN
          INSERT INTO device_costs AS c (device_id, store_id, purchase_cost) VALUES (_id, _store_id, _cost)
          ON CONFLICT (device_id) DO UPDATE SET purchase_cost = EXCLUDED.purchase_cost, updated_at = now() WHERE c.purchase_cost <> EXCLUDED.purchase_cost;
        END IF;
        _keep := _keep || _id;
      ELSE
        PERFORM set_config('product.reason', 'Espelho do Mercado Phone', true); PERFORM set_config('product.sale_id', '', true);
        SELECT * INTO _a FROM accessories WHERE store_id = _store_id AND external_ref = _it->>'ref' FOR UPDATE;
        IF FOUND THEN
          _id := _a.id;
          UPDATE accessories SET archived = false, archived_at = NULL, archived_by = NULL, quantity = greatest((_it->>'quantity')::int, 0),
              sale_price = coalesce((_it->>'sale_price')::numeric(12,2), sale_price)
            WHERE id = _id AND (archived OR archived_at IS NOT NULL OR quantity <> greatest((_it->>'quantity')::int, 0) OR sale_price IS DISTINCT FROM coalesce((_it->>'sale_price')::numeric(12,2), sale_price));
          IF FOUND THEN _adj := _adj + 1; END IF;
        ELSE
          INSERT INTO accessories (store_id, name, quantity, sale_price, category, external_ref)
          VALUES (_store_id, _it->>'model', greatest((_it->>'quantity')::int, 0), (_it->>'sale_price')::numeric(12,2), nullif(_it->>'category', ''), _it->>'ref') RETURNING id INTO _id;
          _adj := _adj + 1;
        END IF;
        IF _cost IS NOT NULL THEN
          INSERT INTO accessory_costs AS c (accessory_id, store_id, unit_cost) VALUES (_id, _store_id, _cost)
          ON CONFLICT (accessory_id) DO UPDATE SET unit_cost = EXCLUDED.unit_cost WHERE c.unit_cost <> EXCLUDED.unit_cost;
        END IF;
        _refs := _refs || (_it->>'ref');
      END IF;
    EXCEPTION WHEN others THEN
      _failed := _failed || (_it->>'ref');
      _problems := _problems || jsonb_build_array(format('%s: %s', left(_it->>'model', 80), CASE WHEN SQLSTATE IN ('P0001', '23505') THEN left(SQLERRM, 200) ELSE 'não foi possível gravar' END));
    END;
  END LOOP;

  -- Aparelhos que não estão mais no estoque de lá: vendidos (se há venda) ou fora do estoque, sempre com histórico.
  FOR _d IN SELECT * FROM devices d WHERE d.store_id = _store_id AND d.archived_at IS NULL AND d.id <> ALL(_keep)
      AND coalesce(d.external_ref, '') <> ALL(_failed) AND d.status IN ('em_transito','em_conferencia','disponivel','reservado','em_assistencia') FOR UPDATE LOOP
    IF EXISTS (SELECT 1 FROM device_reservations r WHERE r.device_id = _d.id AND r.status = 'ativa') THEN
      _problems := _problems || jsonb_build_array(format('%s: tem reserva ativa aqui, mas saiu do estoque do Mercado Phone.', _d.model)); CONTINUE;
    END IF;
    SELECT EXISTS (SELECT 1 FROM historical_sale_items i WHERE i.store_id = _store_id AND (i.device_id = _d.id OR i.imei IN (_d.imei1, _d.imei2))) INTO _sold;
    IF _sold THEN
      UPDATE devices SET status = 'vendido' WHERE id = _d.id;
      UPDATE device_movements SET note = 'Vendido no Mercado Phone' WHERE device_id = _d.id AND to_status = 'vendido' AND note IS NULL;
    ELSE
      UPDATE devices SET archived_at = now() WHERE id = _d.id;
      INSERT INTO device_movements (store_id, device_id, from_status, to_status, note) VALUES (_store_id, _d.id, _d.status, _d.status, 'Fora do estoque do Mercado Phone: retirado pelo espelho');
    END IF;
    _out := _out + 1;
  END LOOP;

  PERFORM set_config('product.reason', 'Espelho do Mercado Phone (sem saldo lá)', true);
  UPDATE accessories SET quantity = 0 WHERE store_id = _store_id AND quantity <> 0 AND coalesce(external_ref, '') <> ALL(_refs || _failed);
  GET DIAGNOSTICS _units = ROW_COUNT;
  PERFORM set_config('product.reason', '', true);
  RETURN jsonb_build_object('created', _created, 'changed', _changed, 'removed', _out, 'accessories', _adj + _units, 'problems', _problems);
END $$;

-- Com o espelho ligado, a venda é lançada no Mercado Phone (aqui ela seria contada em dobro ou perdida).
CREATE FUNCTION public.sales_mirror_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM mercado_phone_import_state WHERE store_id = NEW.store_id AND mirror) THEN
    RAISE EXCEPTION 'Esta loja espelha o Mercado Phone: registre a venda no Mercado Phone e ela aparece aqui em alguns minutos.'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_mirror_guard BEFORE INSERT ON public.sales FOR EACH ROW EXECUTE FUNCTION public.sales_mirror_guard();

REVOKE ALL ON FUNCTION public.mp_mirror_snapshot_sale(uuid), public.mp_mirror_sale(uuid, jsonb, text), public.mp_mirror_remove_missing(uuid, date, date, bigint[]),
  public.mp_mirror_stock(uuid, jsonb), public.sales_mirror_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mp_mirror_sale(uuid, jsonb, text), public.mp_mirror_remove_missing(uuid, date, date, bigint[]), public.mp_mirror_stock(uuid, jsonb) TO service_role;
