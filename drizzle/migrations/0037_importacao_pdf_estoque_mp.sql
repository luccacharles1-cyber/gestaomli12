-- Importação de estoque por PDF, ajustada ao "Relatório de Estoque" do Mercado Phone:
--   - IMEI 2 (o relatório traz os dois IMEIs) entra no cadastro e também identifica o aparelho;
--   - o Id do produto no Mercado Phone vira external_ref "mp:<id>" (mesmo formato da migração de estoque),
--     então uma migração posterior pela API reconhece o mesmo item em vez de duplicar;
--   - o fornecedor do relatório vai para a origem do aparelho (só quando a origem está vazia).

-- Prévia do estoque: o que já existe no Gestão para cada linha (por IMEI/serial/código do Mercado Phone
-- nos aparelhos; código do Mercado Phone, SKU e variação nos acessórios) e se a linha já foi aplicada.
CREATE OR REPLACE FUNCTION public.stock_pdf_preview(_store_id uuid, _file_sha256 text, _rows jsonb)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _out jsonb := '[]'::jsonb; r jsonb; m jsonb; prev jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_store_permission(_store_id, 'manage_inventory') THEN
    RAISE EXCEPTION 'Sem permissão para importar estoque nesta loja.'; END IF;
  IF jsonb_typeof(_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(_rows) > 5000 THEN RAISE EXCEPTION 'Lista de linhas inválida.'; END IF;
  FOR r IN SELECT value FROM jsonb_array_elements(_rows) LOOP
    SELECT jsonb_build_object('import_id', l.import_id, 'status', l.status, 'at', l.created_at) INTO prev
      FROM stock_pdf_import_lines l WHERE l.store_id = _store_id AND l.file_sha256 = _file_sha256 AND l.line_key = r->>'key';
    IF r->>'kind' = 'aparelho' THEN
      SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'model', d.model, 'status', d.status, 'archived', d.archived_at IS NOT NULL)), '[]'::jsonb) INTO m
      FROM devices d WHERE d.store_id = _store_id AND (
           (nullif(r->>'external_ref', '') IS NOT NULL AND d.external_ref = r->>'external_ref')
        OR (nullif(r->>'imei', '') IS NOT NULL AND (d.imei1 = r->>'imei' OR d.imei2 = r->>'imei'))
        OR (nullif(r->>'imei2', '') IS NOT NULL AND (d.imei1 = r->>'imei2' OR d.imei2 = r->>'imei2'))
        OR (nullif(r->>'serial', '') IS NOT NULL AND upper(d.serial_number) = upper(r->>'serial')));
    ELSE
      SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'sku', a.sku, 'quantity', a.quantity, 'archived', a.archived)), '[]'::jsonb) INTO m
      FROM accessories a WHERE a.store_id = _store_id AND (
           (nullif(r->>'external_ref', '') IS NOT NULL AND a.external_ref = r->>'external_ref')
        OR (nullif(r->>'external_ref', '') IS NULL OR NOT EXISTS (SELECT 1 FROM accessories x WHERE x.store_id = _store_id AND x.external_ref = r->>'external_ref'))
           AND nullif(r->>'sku', '') IS NOT NULL AND upper(a.sku) = upper(r->>'sku')
           AND (nullif(r->>'variation', '') IS NULL OR a.name ILIKE '%' || (r->>'variation') || '%')
        OR nullif(r->>'sku', '') IS NULL AND upper(btrim(a.name)) = upper(btrim(coalesce(r->>'name', '')
             || CASE WHEN nullif(btrim(r->>'variation'), '') IS NOT NULL THEN ' — ' || btrim(r->>'variation') ELSE '' END)));
    END IF;
    _out := _out || jsonb_build_array(jsonb_build_object('key', r->>'key', 'matches', m, 'applied', prev));
  END LOOP;
  RETURN _out;
END $function$;

-- Grava o estoque aprovado. Cada linha em sua própria subtransação; o resultado de cada uma volta na
-- resposta e fica no lote. Reenviar o mesmo arquivo pula as linhas já aplicadas.
CREATE OR REPLACE FUNCTION public.stock_pdf_import(_store_id uuid, _file jsonb, _rows jsonb, _client_token text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid(); _imp stock_pdf_imports%ROWTYPE; _sha text; r jsonb; st text; why text; lid uuid; n int;
  dv devices%ROWTYPE; ac accessories%ROWTYPE; q int; target int; cost numeric(12,2); price numeric(12,2);
  _can_cost boolean; _res jsonb := '[]'::jsonb; _imported int := 0; _updated int := 0; _ignored int := 0; _errors int := 0;
  tag text := 'Importação de estoque por PDF';
  stock_status text[] := ARRAY['em_transito','em_conferencia','disponivel','reservado','em_assistencia'];
BEGIN
  IF _uid IS NULL OR NOT public.has_store_permission(_store_id, 'manage_inventory') THEN
    RAISE EXCEPTION 'Sem permissão para importar estoque nesta loja.'; END IF;
  IF coalesce(length(_client_token), 0) NOT BETWEEN 16 AND 100 THEN RAISE EXCEPTION 'Identificador da importação inválido.'; END IF;
  _sha := _file->>'sha256';
  IF coalesce(btrim(_file->>'name'), '') = '' OR coalesce(_sha, '') !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Arquivo inválido.'; END IF;
  IF jsonb_typeof(_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(_rows) NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'Lista de linhas inválida.'; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  SELECT * INTO _imp FROM stock_pdf_imports WHERE store_id = _store_id AND client_token = _client_token;
  IF FOUND THEN RETURN jsonb_build_object('import_id', _imp.id, 'imported', _imp.imported, 'updated', _imp.updated, 'ignored', _imp.ignored,
    'errors', _imp.errors, 'results', _imp.results, 'replayed', true); END IF;
  _can_cost := public.has_store_permission(_store_id, 'view_costs');
  INSERT INTO stock_pdf_imports (store_id, file_name, file_sha256, client_token, lines_sent, created_by)
  VALUES (_store_id, left(btrim(_file->>'name'), 255), _sha, _client_token, jsonb_array_length(_rows), _uid) RETURNING * INTO _imp;

  FOR r IN SELECT value FROM jsonb_array_elements(_rows) LOOP
    st := NULL; why := NULL; lid := NULL; dv := NULL; ac := NULL;
    BEGIN
      IF coalesce(r->>'key', '') = '' THEN RAISE EXCEPTION 'Linha sem identificador.'; END IF;
      cost := CASE WHEN _can_cost AND nullif(r->>'cost', '') IS NOT NULL THEN (r->>'cost')::numeric(12,2) END;
      price := nullif(r->>'price', '')::numeric(12,2);
      IF (cost IS NOT NULL AND cost < 0) OR (price IS NOT NULL AND price < 0) THEN RAISE EXCEPTION 'Valor negativo.'; END IF;
      IF EXISTS (SELECT 1 FROM stock_pdf_import_lines l WHERE l.store_id = _store_id AND l.file_sha256 = _sha AND l.line_key = r->>'key') THEN
        st := 'ignorado'; why := 'Linha já aplicada numa importação anterior deste mesmo arquivo.';

      ELSIF r->>'kind' = 'aparelho' THEN
        IF coalesce(r->>'imei', '') = '' AND coalesce(r->>'imei2', '') = '' AND coalesce(r->>'serial', '') = '' THEN
          st := 'pendente'; why := 'Aparelho sem IMEI nem número de série.';
        ELSIF (nullif(r->>'imei', '') IS NOT NULL AND r->>'imei' !~ '^\d{15}$') OR (nullif(r->>'imei2', '') IS NOT NULL AND r->>'imei2' !~ '^\d{15}$') THEN
          st := 'pendente'; why := 'IMEI precisa ter 15 dígitos.';
        ELSIF r->>'imei' = r->>'imei2' THEN
          st := 'pendente'; why := 'IMEI 1 e IMEI 2 iguais.';
        ELSE
          SELECT count(*) INTO n FROM devices d WHERE d.store_id = _store_id AND (
               (nullif(r->>'external_ref', '') IS NOT NULL AND d.external_ref = r->>'external_ref')
            OR (nullif(r->>'imei', '') IS NOT NULL AND (d.imei1 = r->>'imei' OR d.imei2 = r->>'imei'))
            OR (nullif(r->>'imei2', '') IS NOT NULL AND (d.imei1 = r->>'imei2' OR d.imei2 = r->>'imei2'))
            OR (nullif(r->>'serial', '') IS NOT NULL AND upper(d.serial_number) = upper(r->>'serial')));
          IF n > 1 THEN
            st := 'pendente'; why := 'IMEI, série ou código em mais de um aparelho do Gestão MLI.';
          ELSIF n = 1 THEN
            SELECT * INTO dv FROM devices d WHERE d.store_id = _store_id AND (
                 (nullif(r->>'external_ref', '') IS NOT NULL AND d.external_ref = r->>'external_ref')
              OR (nullif(r->>'imei', '') IS NOT NULL AND (d.imei1 = r->>'imei' OR d.imei2 = r->>'imei'))
              OR (nullif(r->>'imei2', '') IS NOT NULL AND (d.imei1 = r->>'imei2' OR d.imei2 = r->>'imei2'))
              OR (nullif(r->>'serial', '') IS NOT NULL AND upper(d.serial_number) = upper(r->>'serial'))) FOR UPDATE;
            lid := dv.id;
            IF dv.archived_at IS NOT NULL OR NOT (dv.status::text = ANY (stock_status)) THEN
              st := 'ignorado'; why := 'Aparelho já cadastrado e fora do estoque (vendido, devolvido ou excluído). Nada foi alterado.';
            ELSE
              -- Só completa campos vazios; nunca apaga nem troca dado válido.
              UPDATE devices SET
                storage = coalesce(storage, nullif(r->>'storage', '')),
                color = coalesce(color, nullif(r->>'color', '')),
                serial_number = coalesce(serial_number, nullif(r->>'serial', '')),
                imei1 = coalesce(imei1, CASE WHEN nullif(r->>'imei', '') IS NOT NULL AND coalesce(imei2, '') <> r->>'imei' THEN r->>'imei' END),
                imei2 = coalesce(imei2, CASE WHEN nullif(r->>'imei2', '') IS NOT NULL AND coalesce(imei1, r->>'imei', '') <> r->>'imei2' THEN r->>'imei2' END),
                origin_name = coalesce(origin_name, nullif(left(btrim(coalesce(r->>'supplier', '')), 120), '')),
                battery_health = coalesce(battery_health, CASE WHEN coalesce(r->>'battery', '') ~ '^\d{1,3}$' AND (r->>'battery')::int BETWEEN 1 AND 100 THEN (r->>'battery')::int END),
                sale_price = coalesce(sale_price, price),
                external_ref = coalesce(external_ref, nullif(r->>'external_ref', ''))
              WHERE id = dv.id;
              IF cost IS NOT NULL AND NOT EXISTS (SELECT 1 FROM device_costs WHERE device_id = dv.id) THEN
                INSERT INTO device_costs (device_id, store_id, purchase_cost) VALUES (dv.id, _store_id, cost); END IF;
              st := 'atualizado'; why := 'Já cadastrado: só campos vazios foram completados.';
            END IF;
          ELSE
            INSERT INTO devices (store_id, category, model, storage, color, imei1, imei2, serial_number, condition, battery_health,
                                 notes, origin_name, sale_price, status, external_ref)
            VALUES (_store_id, coalesce(nullif(r->>'category', ''), 'iPhone'), left(btrim(r->>'model'), 200), nullif(r->>'storage', ''), nullif(r->>'color', ''),
                    nullif(r->>'imei', ''), nullif(r->>'imei2', ''), nullif(r->>'serial', ''),
                    CASE WHEN r->>'condition' IN ('novo','seminovo') THEN (r->>'condition')::device_condition ELSE 'seminovo'::device_condition END,
                    CASE WHEN coalesce(r->>'battery', '') ~ '^\d{1,3}$' AND (r->>'battery')::int BETWEEN 1 AND 100 THEN (r->>'battery')::int END,
                    nullif(left(coalesce(r->>'notes', ''), 1000), ''), coalesce(nullif(left(btrim(coalesce(r->>'supplier', '')), 120), ''), 'Importação PDF'), price, 'disponivel', nullif(r->>'external_ref', ''))
            RETURNING id INTO lid;
            IF cost IS NOT NULL THEN INSERT INTO device_costs (device_id, store_id, purchase_cost) VALUES (lid, _store_id, cost); END IF;
            UPDATE device_movements SET note = tag WHERE device_id = lid AND from_status IS NULL;
            st := 'importado';
          END IF;
        END IF;

      ELSIF r->>'kind' = 'acessorio' THEN
        IF coalesce(r->>'quantity', '') !~ '^\d{1,6}$' THEN RAISE EXCEPTION 'Quantidade inválida.'; END IF;
        q := (r->>'quantity')::int;
        IF nullif(r->>'local_id', '') IS NOT NULL THEN
          SELECT * INTO ac FROM accessories a WHERE a.id = (r->>'local_id')::uuid AND a.store_id = _store_id FOR UPDATE;
          IF ac.id IS NULL THEN st := 'pendente'; why := 'O cadastro escolhido na prévia não existe mais.'; END IF;
        END IF;
        IF st IS NULL AND ac.id IS NULL THEN
          IF r->>'mode' IS DISTINCT FROM 'criar' THEN
            st := 'pendente'; why := 'Escolha na prévia o cadastro existente ou marque para criar um novo.';
          ELSIF coalesce(btrim(r->>'name'), '') = '' THEN
            st := 'pendente'; why := 'Acessório sem nome.';
          ELSE
            INSERT INTO accessories (store_id, name, sku, quantity, sale_price, category, external_ref)
            VALUES (_store_id, left(btrim(r->>'name') || CASE WHEN nullif(btrim(r->>'variation'), '') IS NOT NULL THEN ' — ' || btrim(r->>'variation') ELSE '' END, 200),
                    nullif(btrim(r->>'sku'), ''), 0, price, nullif(r->>'category', ''), nullif(r->>'external_ref', ''))
            RETURNING id INTO lid;
            IF q > 0 THEN
              PERFORM set_config('product.reason', tag, true); PERFORM set_config('product.sale_id', '', true);
              UPDATE accessories SET quantity = q WHERE id = lid;
              PERFORM set_config('product.reason', '', true);
            END IF;
            IF cost IS NOT NULL THEN INSERT INTO accessory_costs (accessory_id, store_id, unit_cost) VALUES (lid, _store_id, cost); END IF;
            st := 'importado'; why := format('Novo cadastro com saldo %s.', q);
          END IF;
        ELSIF st IS NULL THEN
          lid := ac.id;
          IF ac.archived OR ac.archived_at IS NOT NULL THEN
            st := 'pendente'; why := 'Acessório excluído do estoque; restaure antes de ajustar o saldo.';
          ELSIF r->>'mode' NOT IN ('somar','saldo_final') THEN
            st := 'pendente'; why := 'Confirme se a quantidade do PDF soma ao saldo ou vira o saldo final.';
          ELSIF ac.quantity IS DISTINCT FROM nullif(r->>'expected_quantity', '')::int THEN
            st := 'pendente'; why := format('O saldo mudou desde a prévia (era %s, agora %s). Gere a prévia de novo.', coalesce(r->>'expected_quantity', '?'), ac.quantity);
          ELSE
            target := CASE WHEN r->>'mode' = 'somar' THEN ac.quantity + q ELSE q END;
            IF target <> ac.quantity THEN
              PERFORM set_config('product.reason', tag || CASE WHEN r->>'mode' = 'somar' THEN ' (somado ao saldo)' ELSE ' (saldo final)' END, true);
              PERFORM set_config('product.sale_id', '', true);
              UPDATE accessories SET quantity = target WHERE id = ac.id;
              PERFORM set_config('product.reason', '', true);
            END IF;
            UPDATE accessories SET sale_price = coalesce(sale_price, price), sku = coalesce(sku, nullif(btrim(r->>'sku'), '')),
              external_ref = coalesce(external_ref, nullif(r->>'external_ref', '')) WHERE id = ac.id;
            IF cost IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accessory_costs WHERE accessory_id = ac.id) THEN
              INSERT INTO accessory_costs (accessory_id, store_id, unit_cost) VALUES (ac.id, _store_id, cost); END IF;
            st := 'atualizado'; why := format('Saldo %s → %s.', ac.quantity, target);
          END IF;
        END IF;
      ELSE
        RAISE EXCEPTION 'Tipo de linha inválido.';
      END IF;
      IF st IN ('importado','atualizado') THEN
        INSERT INTO stock_pdf_import_lines (store_id, file_sha256, line_key, import_id, kind, local_id, status)
        VALUES (_store_id, _sha, r->>'key', _imp.id, r->>'kind', lid, st);
      END IF;
    EXCEPTION WHEN others THEN
      st := 'erro'; why := 'Não foi possível gravar: ' || SQLERRM; lid := NULL;
    END;
    IF st = 'importado' THEN _imported := _imported + 1;
    ELSIF st = 'atualizado' THEN _updated := _updated + 1;
    ELSIF st = 'erro' THEN _errors := _errors + 1;
    ELSE _ignored := _ignored + 1; END IF;
    _res := _res || jsonb_build_array(jsonb_build_object('key', r->>'key', 'kind', r->>'kind', 'status', st, 'reason', why, 'local_id', lid));
  END LOOP;

  UPDATE stock_pdf_imports SET imported = _imported, updated = _updated, ignored = _ignored, errors = _errors, results = _res WHERE id = _imp.id;
  INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (_store_id, _uid, 'stock_pdf_import', 'stock_pdf_imports', _imp.id);
  RETURN jsonb_build_object('import_id', _imp.id, 'imported', _imported, 'updated', _updated, 'ignored', _ignored, 'errors', _errors, 'results', _res, 'replayed', false);
END $function$;

REVOKE ALL ON FUNCTION public.stock_pdf_preview(uuid, text, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stock_pdf_import(uuid, jsonb, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_pdf_preview(uuid, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_pdf_import(uuid, jsonb, jsonb, text) TO authenticated;
