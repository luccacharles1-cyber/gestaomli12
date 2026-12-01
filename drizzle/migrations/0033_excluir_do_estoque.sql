-- Estoque: a ação passa a ser só "Excluir" (pedido do dono em 01/12/2026), com "Restaurar" no filtro Excluídos.
--  • Cadastro isolado (regras de 0032): apagado de vez, como antes.
--  • Item com histórico (venda, troca, contrato, crediário, importação ou movimentação de operação): sai do
--    estoque, das listas, do PDV e do Início (archived_at), mantendo status, custo, histórico e vínculos; as
--    vendas continuam em Vendas e nos relatórios. Acessório com saldo tem o saldo zerado com o motivo
--    "Exclusão do cadastro" (histórico de saldo, sem caixa); restaurar devolve esse saldo.
--  • Aparelho reservado continua bloqueado (libere a reserva antes).
--  • Aparelho excluído não pode ser vendido nem reservado (devices_guard), mesmo que o status seja Disponível.
-- Nunca gera venda, estorno ou caixa; cada ação fica no audit_log.

CREATE OR REPLACE FUNCTION public.devices_guard() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.store_id <> OLD.store_id THEN RAISE EXCEPTION 'store_id imutável'; END IF;
  IF TG_OP = 'UPDATE' AND NEW.archived_at IS NOT NULL AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('vendido','reservado') THEN
    RAISE EXCEPTION 'Aparelho excluído do estoque: restaure-o antes de vender ou reservar.'; END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.stock_item_rules(_kind text, _id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE d devices%ROWTYPE; a accessories%ROWTYPE; links int; ops boolean; sname text;
  base text[] := ARRAY['em_transito','em_conferencia','disponivel'];
  hard boolean; block text; history text;
BEGIN
  IF _kind = 'device' THEN
    SELECT * INTO d FROM devices WHERE id = _id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT name INTO sname FROM stores WHERE id = d.store_id;
    links := (SELECT count(*) FROM sale_items WHERE device_id = _id) + (SELECT count(*) FROM sale_trade_ins WHERE device_id = _id)
           + (SELECT count(*) FROM contracts WHERE device_id = _id) + (SELECT count(*) FROM credit_devices WHERE device_id = _id)
           + (SELECT count(*) FROM historical_sale_items WHERE device_id = _id);
    ops := EXISTS (SELECT 1 FROM device_movements WHERE device_id = _id
                    AND (NOT (to_status::text = ANY (base)) OR (from_status IS NOT NULL AND NOT (from_status::text = ANY (base)))));
    hard := links = 0 AND d.external_ref IS NULL AND d.status::text = ANY (base) AND NOT ops;
    history := CASE
      WHEN links > 0 THEN 'Tem venda, troca, contrato, crediário ou histórico de vendas vinculado.'
      WHEN d.external_ref IS NOT NULL THEN 'Veio do Mercado Phone (importação ou migração).'
      WHEN NOT hard THEN 'Já passou por reserva, assistência, venda ou devolução.' END;
    block := CASE
      WHEN d.archived_at IS NOT NULL THEN 'Já foi excluído do estoque.'
      WHEN d.status = 'reservado' THEN 'Aparelho reservado. Use "Liberar reserva" antes de excluir.' END;
    RETURN jsonb_build_object('kind', 'device', 'id', d.id, 'store_id', d.store_id, 'store_name', sname,
      'name', trim(concat_ws(' ', d.model, d.storage, d.color)), 'ident', concat_ws(' / ', d.imei1, d.imei2),
      'serial', d.serial_number, 'status', d.status, 'archived', d.archived_at IS NOT NULL, 'quantity', NULL,
      'hard_delete', hard, 'history', history, 'delete_block', block, 'can_unarchive', d.archived_at IS NOT NULL);
  ELSIF _kind = 'accessory' THEN
    SELECT * INTO a FROM accessories WHERE id = _id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT name INTO sname FROM stores WHERE id = a.store_id;
    links := (SELECT count(*) FROM sale_product_items WHERE accessory_id = _id);
    ops := EXISTS (SELECT 1 FROM accessory_movements WHERE accessory_id = _id AND (sale_id IS NOT NULL OR reason LIKE 'Migração%'));
    hard := a.quantity = 0 AND links = 0 AND a.external_ref IS NULL AND NOT ops;
    history := CASE
      WHEN links > 0 THEN 'Tem vendas registradas.'
      WHEN a.external_ref IS NOT NULL THEN 'Veio da migração do Mercado Phone.'
      WHEN ops THEN 'Tem movimentações de venda ou de migração.'
      WHEN a.quantity > 0 THEN format('Tem saldo de %s unidade(s), que será zerado com o motivo "Exclusão do cadastro".', a.quantity) END;
    block := CASE WHEN a.archived THEN 'Já foi excluído do estoque.' END;
    RETURN jsonb_build_object('kind', 'accessory', 'id', a.id, 'store_id', a.store_id, 'store_name', sname,
      'name', a.name, 'ident', a.sku, 'serial', NULL, 'status', NULL, 'archived', a.archived, 'quantity', a.quantity,
      'hard_delete', hard, 'history', history, 'delete_block', block, 'can_unarchive', a.archived);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.stock_item_rules(text, uuid) FROM PUBLIC, anon, authenticated;

-- 'delete' = Excluir (de vez se isolado; senão sai do estoque); 'unarchive' = Restaurar. 'archive' continua aceito
-- (mesmo efeito da exclusão de item com histórico) para não quebrar telas antigas abertas.
CREATE OR REPLACE FUNCTION public.stock_item_action(_kind text, _id uuid, _action text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r jsonb; sid uuid; paths jsonb := '[]'::jsonb; msg text; prev int; q int;
  ent text := CASE _kind WHEN 'device' THEN 'devices' ELSE 'accessories' END;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF _kind NOT IN ('device','accessory') OR _action NOT IN ('delete','archive','unarchive') THEN RAISE EXCEPTION 'Ação inválida.'; END IF;
  IF _kind = 'device' THEN SELECT store_id INTO sid FROM devices WHERE id = _id; ELSE SELECT store_id INTO sid FROM accessories WHERE id = _id; END IF;
  IF sid IS NULL OR NOT public.has_store_permission(sid, 'manage_inventory') THEN RAISE EXCEPTION 'Item não encontrado nesta loja.'; END IF;
  PERFORM 1 FROM stores WHERE id = sid FOR UPDATE;
  IF _kind = 'device' THEN PERFORM 1 FROM devices WHERE id = _id FOR UPDATE; ELSE PERFORM 1 FROM accessories WHERE id = _id FOR UPDATE; END IF;
  r := public.stock_item_rules(_kind, _id);

  IF _action IN ('delete','archive') THEN
    IF r->>'delete_block' IS NOT NULL THEN RAISE EXCEPTION '%', r->>'delete_block'; END IF;
    IF _action = 'delete' AND (r->>'hard_delete')::boolean THEN
      INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (sid, auth.uid(), 'excluir_cadastro', ent, _id);
      IF _kind = 'device' THEN
        SELECT coalesce(jsonb_agg(path), '[]'::jsonb) INTO paths FROM device_photos WHERE device_id = _id;
        DELETE FROM devices WHERE id = _id;
      ELSE
        DELETE FROM accessory_movements WHERE accessory_id = _id;
        DELETE FROM accessories WHERE id = _id;
      END IF;
      msg := 'Cadastro excluído.';
    ELSE
      IF _kind = 'device' THEN
        UPDATE devices SET archived_at = now(), archived_by = auth.uid() WHERE id = _id;
      ELSE
        SELECT quantity INTO q FROM accessories WHERE id = _id;
        IF q > 0 THEN
          PERFORM set_config('product.reason', 'Exclusão do cadastro', true); PERFORM set_config('product.sale_id', '', true);
          UPDATE accessories SET quantity = 0 WHERE id = _id;
          PERFORM set_config('product.reason', '', true);
        END IF;
        UPDATE accessories SET archived = true, archived_at = now(), archived_by = auth.uid() WHERE id = _id;
      END IF;
      INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (sid, auth.uid(), 'excluir_do_estoque', ent, _id);
      msg := 'Item excluído do estoque. O histórico de vendas continua disponível.';
    END IF;
  ELSE
    IF NOT (r->>'can_unarchive')::boolean THEN RAISE EXCEPTION 'Este item não foi excluído.'; END IF;
    IF _kind = 'device' THEN
      UPDATE devices SET archived_at = NULL, archived_by = NULL WHERE id = _id;
    ELSE
      UPDATE accessories SET archived = false, archived_at = NULL, archived_by = NULL WHERE id = _id;
      -- Devolve o saldo zerado na exclusão (se nada mexeu no saldo depois dela).
      SELECT previous_quantity INTO prev FROM accessory_movements
       WHERE accessory_id = _id AND reason = 'Exclusão do cadastro' AND new_quantity = 0 ORDER BY created_at DESC LIMIT 1;
      IF prev > 0 AND (SELECT quantity FROM accessories WHERE id = _id) = 0 THEN
        PERFORM set_config('product.reason', 'Restauração do cadastro', true); PERFORM set_config('product.sale_id', '', true);
        UPDATE accessories SET quantity = prev WHERE id = _id;
        PERFORM set_config('product.reason', '', true);
      END IF;
    END IF;
    INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (sid, auth.uid(), 'restaurar', ent, _id);
    msg := 'Item restaurado com o mesmo status e saldo de antes.';
  END IF;
  RETURN jsonb_build_object('message', msg, 'photo_paths', paths);
END $$;
