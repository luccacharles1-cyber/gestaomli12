-- Venda importada do Mercado Phone dá baixa no estoque e ganha custo/lucro automaticamente.
-- historical_sale_apply_stock(venda): para cada item, acha o aparelho (IMEI ou código do Mercado Phone
-- "Id: N" → external_ref "mp:N") ou o acessório (código do Mercado Phone) no estoque do Gestão MLI:
--   - aparelho em estoque → "vendido", ligado ao item, movimento "Vendido no Mercado Phone (venda …)";
--   - acessório ativo → saldo − quantidade (nunca abaixo de zero), com o mesmo motivo; o desconto fica em
--     historical_sale_stock_moves para a exclusão da venda devolver;
--   - custo do item copiado do cadastro (device_costs / accessory_costs) para historical_sale_item_costs,
--     então historical_sale_profit calcula total − custos quando todos os itens têm custo.
-- Roda uma vez por venda (stock_applied_at). As vendas que já estavam no histórico ficam marcadas como
-- aplicadas (antigas, ou já baixadas à mão), para nunca descontar duas vezes.

ALTER TABLE public.historical_sales ADD COLUMN IF NOT EXISTS stock_applied_at timestamptz;
UPDATE public.historical_sales SET stock_applied_at = now() WHERE stock_applied_at IS NULL;

CREATE TABLE public.historical_sale_stock_moves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  historical_sale_id uuid NOT NULL REFERENCES public.historical_sales(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  accessory_id uuid NOT NULL REFERENCES public.accessories(id) ON DELETE CASCADE,
  quantity integer NOT NULL CHECK (quantity > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.historical_sale_stock_moves TO authenticated;
GRANT ALL ON public.historical_sale_stock_moves TO service_role;
ALTER TABLE public.historical_sale_stock_moves ENABLE ROW LEVEL SECURITY;
CREATE POLICY "members read sale stock moves" ON public.historical_sale_stock_moves FOR SELECT TO authenticated USING (public.is_store_member(store_id));

CREATE OR REPLACE FUNCTION public.historical_sale_apply_stock(_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE h historical_sales%ROWTYPE; it record; dv devices%ROWTYPE; ac accessories%ROWTYPE; ref text; take int;
  v_note text; n_dev int := 0; n_acc int := 0; missing jsonb := '[]'::jsonb; c numeric(12,2);
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT * INTO h FROM historical_sales WHERE id = _id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Venda não encontrada.'; END IF;
  IF NOT has_store_permission(h.store_id, 'manage_team') THEN RAISE EXCEPTION 'Sem permissão para dar baixa de vendas importadas.'; END IF;
  IF h.stock_applied_at IS NOT NULL THEN
    RETURN jsonb_build_object('already', true, 'devices', 0, 'accessories', 0, 'missing', '[]'::jsonb);
  END IF;
  v_note := format('Vendido no Mercado Phone (venda %s, %s)', coalesce(h.source_sale_id, 'importada'), to_char(h.sold_on, 'DD/MM/YYYY'));

  FOR it IN SELECT * FROM historical_sale_items WHERE historical_sale_id = h.id ORDER BY position LOOP
    ref := 'mp:' || substring(it.description FROM 'Id: ?(\d+)');
    dv := NULL; ac := NULL; c := NULL;
    IF it.kind = 'aparelho' OR it.imei IS NOT NULL THEN
      SELECT * INTO dv FROM devices d WHERE d.store_id = h.store_id AND d.archived_at IS NULL
         AND ((it.imei IS NOT NULL AND (d.imei1 = it.imei OR d.imei2 = it.imei)) OR (ref IS NOT NULL AND d.external_ref = ref))
       ORDER BY (d.status = 'disponivel') DESC LIMIT 1 FOR UPDATE;
    END IF;
    IF dv.id IS NOT NULL THEN
      IF dv.status IN ('em_transito','em_conferencia','disponivel','reservado','em_assistencia')
         AND NOT EXISTS (SELECT 1 FROM device_reservations r WHERE r.device_id = dv.id AND r.status = 'ativa') THEN
        UPDATE devices SET status = 'vendido', sale_price = coalesce(nullif(it.unit_price, 0), sale_price) WHERE id = dv.id;
        UPDATE device_movements m SET note = v_note WHERE m.device_id = dv.id AND m.to_status = 'vendido' AND m.note IS NULL;
        n_dev := n_dev + 1;
      END IF;
      UPDATE historical_sale_items SET device_id = dv.id WHERE id = it.id;
      SELECT total_cost INTO c FROM device_costs WHERE device_id = dv.id;
    ELSE
      IF ref IS NOT NULL THEN
        SELECT * INTO ac FROM accessories a WHERE a.store_id = h.store_id AND a.external_ref = ref AND NOT a.archived AND a.archived_at IS NULL FOR UPDATE;
      END IF;
      IF ac.id IS NOT NULL THEN
        take := least(ac.quantity, it.quantity);
        IF take > 0 THEN
          PERFORM set_config('product.reason', v_note, true); PERFORM set_config('product.sale_id', '', true);
          UPDATE accessories SET quantity = quantity - take WHERE id = ac.id;
          PERFORM set_config('product.reason', '', true);
          INSERT INTO historical_sale_stock_moves (historical_sale_id, store_id, accessory_id, quantity) VALUES (h.id, h.store_id, ac.id, take);
          n_acc := n_acc + take;
        END IF;
        IF take < it.quantity THEN missing := missing || jsonb_build_array(format('%s: saldo insuficiente no Gestão MLI', left(it.description, 80))); END IF;
        SELECT unit_cost INTO c FROM accessory_costs WHERE accessory_id = ac.id;
      ELSE
        missing := missing || jsonb_build_array(format('%s: não encontrado no estoque do Gestão MLI', left(it.description, 80)));
      END IF;
    END IF;
    IF c IS NOT NULL AND NOT EXISTS (SELECT 1 FROM historical_sale_item_costs WHERE item_id = it.id) THEN
      INSERT INTO historical_sale_item_costs (item_id, store_id, unit_cost) VALUES (it.id, h.store_id, c);
    END IF;
  END LOOP;

  UPDATE historical_sales SET stock_applied_at = now() WHERE id = h.id;
  INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (h.store_id, auth.uid(), 'baixa_venda_mercado_phone', 'historical_sales', h.id);
  RETURN jsonb_build_object('already', false, 'devices', n_dev, 'accessories', n_acc, 'missing', missing,
    'profit', historical_sale_profit(h.id));
END $$;

-- Exclusão da venda importada: agora também devolve os acessórios descontados pela baixa automática.
CREATE OR REPLACE FUNCTION public.historical_sale_delete(_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE h historical_sales%ROWTYPE; dv record; mv record; n_back int := 0; n_acc int := 0;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT * INTO h FROM historical_sales WHERE id = _id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Venda não encontrada.'; END IF;
  IF NOT has_store_permission(h.store_id, 'manage_team') THEN RAISE EXCEPTION 'Sem permissão para excluir vendas importadas.'; END IF;

  FOR dv IN
    SELECT d.id FROM historical_sale_items i JOIN devices d ON d.id = i.device_id
     WHERE i.historical_sale_id = h.id AND d.status = 'vendido' AND d.archived_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE si.device_id = d.id AND s.status = 'concluida')
       AND (SELECT m.note FROM device_movements m WHERE m.device_id = d.id ORDER BY m.created_at DESC LIMIT 1) LIKE 'Vendido no Mercado Phone%'
     FOR UPDATE OF d
  LOOP
    UPDATE devices SET status = 'disponivel' WHERE id = dv.id;
    UPDATE device_movements SET note = format('Venda %s do Mercado Phone excluída: voltou ao estoque', coalesce(h.source_sale_id, 'importada'))
     WHERE device_id = dv.id AND to_status = 'disponivel' AND note IS NULL;
    n_back := n_back + 1;
  END LOOP;

  FOR mv IN SELECT m.accessory_id, sum(m.quantity)::int AS q FROM historical_sale_stock_moves m WHERE m.historical_sale_id = h.id GROUP BY m.accessory_id LOOP
    PERFORM 1 FROM accessories WHERE id = mv.accessory_id FOR UPDATE;
    PERFORM set_config('product.reason', format('Venda %s do Mercado Phone excluída: voltou ao estoque', coalesce(h.source_sale_id, 'importada')), true);
    PERFORM set_config('product.sale_id', '', true);
    UPDATE accessories SET quantity = quantity + mv.q WHERE id = mv.accessory_id;
    PERFORM set_config('product.reason', '', true);
    n_acc := n_acc + mv.q;
  END LOOP;

  UPDATE sale_history_imports SET imported = greatest(imported - 1, 0), imported_total = imported_total - h.total WHERE id = h.import_id;
  DELETE FROM historical_sales WHERE id = h.id;
  INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (h.store_id, auth.uid(), 'excluir_venda_importada', 'historical_sales', h.id);
  RETURN jsonb_build_object('deleted', true, 'devices_back', n_back, 'accessories_back', n_acc, 'total', h.total, 'sold_on', h.sold_on);
END $$;

REVOKE ALL ON FUNCTION public.historical_sale_apply_stock(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.historical_sale_apply_stock(uuid) TO authenticated;
