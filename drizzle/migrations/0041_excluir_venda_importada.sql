-- Excluir uma venda importada do Mercado Phone (histórico): some do histórico, do Dashboard e dos relatórios.
-- Só vendas do histórico: as vendas do PDV continuam com "Cancelar venda" (estorna estoque e financeiro e
-- preserva o recibo). Aparelhos que tiveram baixa por causa desta venda (ligados ao item e com o último
-- movimento "Vendido no Mercado Phone") voltam para disponível. O lote de importação tem seus totais
-- corrigidos e a exclusão fica na auditoria. Depois de excluída, a venda pode ser importada de novo.

CREATE OR REPLACE FUNCTION public.historical_sale_delete(_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE h historical_sales%ROWTYPE; dv record; n_back int := 0;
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

  UPDATE sale_history_imports SET imported = greatest(imported - 1, 0), imported_total = imported_total - h.total WHERE id = h.import_id;
  DELETE FROM historical_sales WHERE id = h.id;
  INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (h.store_id, auth.uid(), 'excluir_venda_importada', 'historical_sales', h.id);
  RETURN jsonb_build_object('deleted', true, 'devices_back', n_back, 'total', h.total, 'sold_on', h.sold_on);
END $$;

REVOKE ALL ON FUNCTION public.historical_sale_delete(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.historical_sale_delete(uuid) TO authenticated;
