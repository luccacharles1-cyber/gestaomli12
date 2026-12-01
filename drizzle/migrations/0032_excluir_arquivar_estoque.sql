-- Estoque nativo: "Excluir cadastro" (cadastro feito por engano, isolado) e "Arquivar"/"Desarquivar" (itens
-- fora do estoque que precisam manter o histórico), para Aparelhos e Acessórios.
-- Regras (revalidadas com o item travado no momento da ação):
--  • Excluir: sem venda, troca, contrato, crediário, histórico importado, origem do Mercado Phone (external_ref)
--    nem movimentação de operação. O registro interno de criação não impede: para aparelhos, o histórico de
--    status só com Em trânsito/Em conferência/Disponível; para acessórios, só o "Cadastro inicial" e ajustes
--    manuais, com saldo zerado. Excluir apaga o item e esses registros internos (custos, IMEIs, fotos, histórico).
--  • Arquivar: aparelho Vendido / Devolvido ao fornecedor / Devolvido ao cliente, ou acessório com saldo zero.
--    Status, saldo, histórico, vínculos e o external_ref ficam como estão; o item só sai das listas e do PDV.
--  • Desarquivar: devolve o item às listas com o mesmo status e saldo (nada volta à venda sozinho).
-- Quem pode: dono da loja ou quem tem "Gerenciar estoque" (manage_inventory). Nunca gera venda, estorno ou caixa.
-- Cada ação fica no audit_log (usuário, data, loja, ação).

ALTER TABLE public.devices ADD COLUMN IF NOT EXISTS archived_at timestamptz, ADD COLUMN IF NOT EXISTS archived_by uuid;
ALTER TABLE public.accessories ADD COLUMN IF NOT EXISTS archived_at timestamptz, ADD COLUMN IF NOT EXISTS archived_by uuid;
UPDATE public.accessories SET archived_at = coalesce(archived_at, now()) WHERE archived AND archived_at IS NULL;

-- Aparelho arquivado não volta ao estoque vendável sem ser desarquivado antes.
CREATE OR REPLACE FUNCTION public.devices_guard() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.store_id <> OLD.store_id THEN RAISE EXCEPTION 'store_id imutável'; END IF;
  IF NEW.archived_at IS NOT NULL AND NEW.status IN ('em_transito','em_conferencia','disponivel','reservado','em_assistencia') THEN
    RAISE EXCEPTION 'Aparelho arquivado: desarquive antes de recolocá-lo no estoque.'; END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- Regras de um item (sem checar permissão). Usada pela consulta da tela e, de novo, na hora da ação.
CREATE OR REPLACE FUNCTION public.stock_item_rules(_kind text, _id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE d devices%ROWTYPE; a accessories%ROWTYPE; links int; ops boolean; sname text;
  base text[] := ARRAY['em_transito','em_conferencia','disponivel'];
  del_block text; arc_block text;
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
    del_block := CASE
      WHEN d.status = 'reservado' THEN 'Aparelho reservado. Use "Liberar reserva" antes.'
      WHEN links > 0 THEN 'Tem venda, troca, contrato, crediário ou histórico de vendas vinculado. Use Arquivar quando ele sair do estoque.'
      WHEN d.external_ref IS NOT NULL THEN 'Veio do Mercado Phone (importação ou migração). Use Arquivar quando ele sair do estoque.'
      WHEN NOT (d.status::text = ANY (base)) OR ops THEN 'Já passou por reserva, assistência, venda ou devolução. Use Arquivar.'
    END;
    arc_block := CASE
      WHEN d.archived_at IS NOT NULL THEN 'Já está arquivado.'
      WHEN d.status = 'disponivel' THEN 'Ainda está à venda. Venda pelo PDV ou altere o status em Editar.'
      WHEN d.status = 'reservado' THEN 'Está reservado. Use "Liberar reserva" ou conclua a venda.'
      WHEN d.status::text IN ('em_transito','em_conferencia','em_assistencia') THEN 'Ainda faz parte do estoque da loja. Altere o status em Editar.'
    END;
    RETURN jsonb_build_object('kind', 'device', 'id', d.id, 'store_id', d.store_id, 'store_name', sname,
      'name', trim(concat_ws(' ', d.model, d.storage, d.color)),
      'ident', coalesce(concat_ws(' / ', d.imei1, d.imei2), '') , 'serial', d.serial_number, 'status', d.status,
      'archived', d.archived_at IS NOT NULL, 'quantity', NULL,
      'can_delete', del_block IS NULL, 'delete_block', del_block,
      'can_archive', arc_block IS NULL, 'archive_block', arc_block,
      'can_unarchive', d.archived_at IS NOT NULL);
  ELSIF _kind = 'accessory' THEN
    SELECT * INTO a FROM accessories WHERE id = _id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT name INTO sname FROM stores WHERE id = a.store_id;
    links := (SELECT count(*) FROM sale_product_items WHERE accessory_id = _id);
    ops := EXISTS (SELECT 1 FROM accessory_movements WHERE accessory_id = _id AND (sale_id IS NOT NULL OR reason LIKE 'Migração%'));
    del_block := CASE
      WHEN a.quantity > 0 THEN format('Saldo de %s unidade(s). Zere em "Ajustar quantidade" (com o motivo) antes.', a.quantity)
      WHEN links > 0 THEN 'Tem vendas registradas. Use Arquivar.'
      WHEN a.external_ref IS NOT NULL THEN 'Veio da migração do Mercado Phone. Use Arquivar.'
      WHEN ops THEN 'Tem movimentações de venda ou de migração. Use Arquivar.'
    END;
    arc_block := CASE
      WHEN a.archived THEN 'Já está arquivado.'
      WHEN a.quantity > 0 THEN format('Saldo de %s unidade(s). Ajuste a quantidade para zero em "Ajustar quantidade" antes de arquivar.', a.quantity)
    END;
    RETURN jsonb_build_object('kind', 'accessory', 'id', a.id, 'store_id', a.store_id, 'store_name', sname,
      'name', a.name, 'ident', a.sku, 'serial', NULL, 'status', NULL, 'archived', a.archived, 'quantity', a.quantity,
      'can_delete', del_block IS NULL, 'delete_block', del_block,
      'can_archive', arc_block IS NULL, 'archive_block', arc_block,
      'can_unarchive', a.archived);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.stock_item_rules(text, uuid) FROM PUBLIC, anon, authenticated;

-- Consulta da tela: o que dá para fazer com o item (só para quem pode gerenciar o estoque da loja dele).
CREATE OR REPLACE FUNCTION public.stock_item_eligibility(_kind text, _id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r jsonb;
BEGIN
  r := public.stock_item_rules(_kind, _id);
  IF r IS NULL OR auth.uid() IS NULL OR NOT public.has_store_permission((r->>'store_id')::uuid, 'manage_inventory') THEN
    RAISE EXCEPTION 'Item não encontrado nesta loja.'; END IF;
  RETURN r;
END $$;

-- Ação: trava a loja e o item, confere as regras de novo e executa. Devolve a mensagem e, ao excluir um
-- aparelho, os caminhos das fotos para a tela apagar os arquivos.
CREATE OR REPLACE FUNCTION public.stock_item_action(_kind text, _id uuid, _action text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r jsonb; sid uuid; paths jsonb := '[]'::jsonb; msg text; ent text := CASE _kind WHEN 'device' THEN 'devices' ELSE 'accessories' END;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF _kind NOT IN ('device','accessory') OR _action NOT IN ('delete','archive','unarchive') THEN RAISE EXCEPTION 'Ação inválida.'; END IF;
  IF _kind = 'device' THEN SELECT store_id INTO sid FROM devices WHERE id = _id; ELSE SELECT store_id INTO sid FROM accessories WHERE id = _id; END IF;
  IF sid IS NULL OR NOT public.has_store_permission(sid, 'manage_inventory') THEN RAISE EXCEPTION 'Item não encontrado nesta loja.'; END IF;
  -- Mesma ordem de travas do PDV (loja, depois o item): uma venda em andamento termina antes ou espera.
  PERFORM 1 FROM stores WHERE id = sid FOR UPDATE;
  IF _kind = 'device' THEN PERFORM 1 FROM devices WHERE id = _id FOR UPDATE; ELSE PERFORM 1 FROM accessories WHERE id = _id FOR UPDATE; END IF;
  r := public.stock_item_rules(_kind, _id);

  IF _action = 'delete' THEN
    IF NOT (r->>'can_delete')::boolean THEN RAISE EXCEPTION '%', r->>'delete_block'; END IF;
    INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (sid, auth.uid(), 'excluir_cadastro', ent, _id);
    IF _kind = 'device' THEN
      SELECT coalesce(jsonb_agg(path), '[]'::jsonb) INTO paths FROM device_photos WHERE device_id = _id;
      DELETE FROM devices WHERE id = _id; -- custos, IMEIs, fotos e histórico de status saem em cascata
    ELSE
      DELETE FROM accessory_movements WHERE accessory_id = _id; -- só "Cadastro inicial" e ajustes manuais (regra acima)
      DELETE FROM accessories WHERE id = _id;                   -- custo sai em cascata
    END IF;
    msg := 'Cadastro excluído.';
  ELSIF _action = 'archive' THEN
    IF NOT (r->>'can_archive')::boolean THEN RAISE EXCEPTION '%', r->>'archive_block'; END IF;
    IF _kind = 'device' THEN UPDATE devices SET archived_at = now(), archived_by = auth.uid() WHERE id = _id;
    ELSE UPDATE accessories SET archived = true, archived_at = now(), archived_by = auth.uid() WHERE id = _id; END IF;
    INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (sid, auth.uid(), 'arquivar', ent, _id);
    msg := 'Item arquivado. O histórico continua disponível.';
  ELSE
    IF NOT (r->>'can_unarchive')::boolean THEN RAISE EXCEPTION 'Este item não está arquivado.'; END IF;
    IF _kind = 'device' THEN UPDATE devices SET archived_at = NULL, archived_by = NULL WHERE id = _id;
    ELSE UPDATE accessories SET archived = false, archived_at = NULL, archived_by = NULL WHERE id = _id; END IF;
    INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (sid, auth.uid(), 'desarquivar', ent, _id);
    msg := 'Item desarquivado com o mesmo status e saldo de antes.';
  END IF;
  RETURN jsonb_build_object('message', msg, 'photo_paths', paths);
END $$;

REVOKE ALL ON FUNCTION public.stock_item_eligibility(text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stock_item_action(text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_item_eligibility(text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_item_action(text, uuid, text) TO authenticated;
