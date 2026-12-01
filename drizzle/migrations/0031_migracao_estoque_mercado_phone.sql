-- Migração definitiva do estoque do Mercado Phone para o estoque nativo (Aparelhos e Acessórios).
-- Fluxo: prévia (sem gravar estoque) → aprovação do dono (com decisões) → virada (nova leitura igual à
-- aprovada, snapshot da origem e dos saldos locais, carga) → conferência → conclusão. Depois da virada o
-- Gestão MLI é a fonte oficial do estoque e a consulta ao Mercado Phone pode ser desligada por loja.
-- Só o dono da loja usa estas funções. A carga não cria venda, recebimento nem lançamento de caixa:
-- aparelhos entram como cadastro (histórico de status anotado como migração) e acessórios entram pelo
-- histórico de saldo (accessory_movements) com o motivo "Migração de saldo do Mercado Phone".

CREATE TABLE public.stock_migration_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  source text NOT NULL DEFAULT 'mercado_phone' CHECK (source = 'mercado_phone'),
  status text NOT NULL DEFAULT 'previa' CHECK (status IN ('previa','aprovada','aplicada','concluida','substituida')),
  fetched_at timestamptz NOT NULL,
  source_hash text NOT NULL CHECK (source_hash ~ '^[0-9a-f]{64}$'),
  summary jsonb NOT NULL,
  plan jsonb NOT NULL,
  decisions jsonb NOT NULL DEFAULT '{}'::jsonb,
  result jsonb,
  client_token text NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_by uuid, approved_at timestamptz,
  applied_by uuid, applied_at timestamptz,
  concluded_by uuid, concluded_at timestamptz,
  UNIQUE (store_id, client_token)
);
CREATE INDEX stock_migration_batches_store ON public.stock_migration_batches (store_id, created_at DESC);

-- Snapshots: estoque lido na prévia e na virada (com custo) e cadastros locais afetados, antes da carga.
CREATE TABLE public.stock_migration_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES public.stock_migration_batches(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('origem_previa','origem_virada','local_antes')),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_migration_snapshots_batch ON public.stock_migration_snapshots (batch_id);

-- Por loja: lote que fez a virada e se a consulta de estoque ao Mercado Phone continua ligada.
CREATE TABLE public.stock_migration_settings (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  stock_query_enabled boolean NOT NULL DEFAULT true,
  migrated_batch_id uuid REFERENCES public.stock_migration_batches(id),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.stock_migration_batches, public.stock_migration_snapshots, public.stock_migration_settings TO authenticated;
GRANT ALL ON public.stock_migration_batches, public.stock_migration_snapshots, public.stock_migration_settings TO service_role;
ALTER TABLE public.stock_migration_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_migration_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_migration_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "owner reads stock migrations" ON public.stock_migration_batches FOR SELECT TO authenticated USING (public.is_store_owner(store_id));
CREATE POLICY "owner reads stock migration snapshots" ON public.stock_migration_snapshots FOR SELECT TO authenticated USING (public.is_store_owner(store_id));
CREATE POLICY "members read stock migration settings" ON public.stock_migration_settings FOR SELECT TO authenticated USING (public.is_store_member(store_id));

-- Prévia: guarda o plano montado no servidor e o estoque lido. Não toca em Aparelhos nem Acessórios.
CREATE OR REPLACE FUNCTION public.stock_migration_save_preview(
  _store_id uuid, _client_token text, _fetched_at timestamptz, _source_hash text, _summary jsonb, _plan jsonb, _source jsonb
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_store_owner(_store_id) THEN RAISE EXCEPTION 'Só o dono da loja migra o estoque.'; END IF;
  IF coalesce(length(_client_token), 0) NOT BETWEEN 16 AND 100 THEN RAISE EXCEPTION 'Identificador da prévia inválido.'; END IF;
  IF jsonb_typeof(_plan->'lines') IS DISTINCT FROM 'array' OR jsonb_typeof(_source) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Prévia inválida.'; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  SELECT id INTO _id FROM stock_migration_batches WHERE store_id = _store_id AND client_token = _client_token;
  IF FOUND THEN RETURN _id; END IF;
  IF EXISTS (SELECT 1 FROM stock_migration_batches WHERE store_id = _store_id AND status IN ('aplicada','concluida')) THEN
    RAISE EXCEPTION 'A virada do estoque desta loja já foi feita. Confira o relatório da migração.'; END IF;
  UPDATE stock_migration_batches SET status = 'substituida' WHERE store_id = _store_id AND status IN ('previa','aprovada');
  INSERT INTO stock_migration_batches (store_id, fetched_at, source_hash, summary, plan, client_token, created_by)
  VALUES (_store_id, _fetched_at, _source_hash, _summary, _plan, _client_token, auth.uid()) RETURNING id INTO _id;
  INSERT INTO stock_migration_snapshots (batch_id, store_id, kind, payload) VALUES (_id, _store_id, 'origem_previa', _source);
  RETURN _id;
END $$;

-- Aprovação: guarda só decisões válidas — {"<linha>": {"choice": "mesmas"|"manter", "price": "123.45"}}.
CREATE OR REPLACE FUNCTION public.stock_migration_approve(_batch_id uuid, _decisions jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE b stock_migration_batches%ROWTYPE; clean_dec jsonb := '{}'::jsonb; l jsonb; v jsonb; one jsonb;
BEGIN
  SELECT * INTO b FROM stock_migration_batches WHERE id = _batch_id;
  IF NOT FOUND OR auth.uid() IS NULL OR NOT public.is_store_owner(b.store_id) THEN RAISE EXCEPTION 'Migração não encontrada.'; END IF;
  IF b.status NOT IN ('previa','aprovada') THEN RAISE EXCEPTION 'Esta prévia não pode mais ser aprovada.'; END IF;
  FOR l IN SELECT value FROM jsonb_array_elements(b.plan->'lines') LOOP
    v := coalesce(_decisions->(l->>'key'), '{}'::jsonb); one := '{}'::jsonb;
    IF l->>'action' = 'existente' AND v->>'choice' IN ('mesmas','manter') THEN one := one || jsonb_build_object('choice', v->>'choice'); END IF;
    IF l->>'action' IN ('criar','existente','conciliar') AND nullif(l->'data'->>'sale_price', '') IS NULL
       AND coalesce(v->>'price', '') ~ '^\d{1,10}(\.\d{1,2})?$' AND (v->>'price')::numeric > 0 THEN
      one := one || jsonb_build_object('price', v->>'price'); END IF;
    IF one <> '{}'::jsonb THEN clean_dec := clean_dec || jsonb_build_object(l->>'key', one); END IF;
  END LOOP;
  UPDATE stock_migration_batches SET decisions = clean_dec, status = 'aprovada', approved_by = auth.uid(), approved_at = now() WHERE id = _batch_id;
END $$;

-- Virada: exige que o estoque lido agora seja igual ao aprovado. Em série por loja; cada linha é conferida
-- de novo no banco e falha sozinha (fica pendente) sem desfazer as outras. Repetir devolve o mesmo resultado;
-- um novo lote reconhece o que já entrou pelo external_ref, IMEI ou série e não duplica itens nem saldos.
CREATE OR REPLACE FUNCTION public.stock_migration_apply(_batch_id uuid, _source_hash text, _source jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  b stock_migration_batches%ROWTYPE; l jsonb; d jsonb; dec jsonb; res jsonb := '[]'::jsonb;
  st text; why text; lid uuid; n int; q int; price numeric(12,2); cost numeric(12,2); tag text;
  dv devices%ROWTYPE; ac accessories%ROWTYPE;
  stock_status text[] := ARRAY['em_transito','em_conferencia','disponivel','reservado','em_assistencia'];
BEGIN
  SELECT * INTO b FROM stock_migration_batches WHERE id = _batch_id;
  IF NOT FOUND OR auth.uid() IS NULL OR NOT public.is_store_owner(b.store_id) THEN RAISE EXCEPTION 'Migração não encontrada.'; END IF;
  PERFORM 1 FROM stores WHERE id = b.store_id FOR UPDATE;
  SELECT * INTO b FROM stock_migration_batches WHERE id = _batch_id FOR UPDATE;
  IF b.status IN ('aplicada','concluida') THEN RETURN b.result || jsonb_build_object('replayed', true); END IF;
  IF b.status <> 'aprovada' THEN RAISE EXCEPTION 'Aprove a prévia antes de fazer a virada.'; END IF;
  IF _source_hash IS DISTINCT FROM b.source_hash THEN
    RAISE EXCEPTION 'O estoque do Mercado Phone mudou desde a prévia aprovada. Gere e aprove uma nova prévia.'; END IF;
  tag := 'Migração de saldo do Mercado Phone · lote ' || left(b.id::text, 8);

  INSERT INTO stock_migration_snapshots (batch_id, store_id, kind, payload) VALUES (b.id, b.store_id, 'origem_virada', coalesce(_source, '[]'::jsonb));
  INSERT INTO stock_migration_snapshots (batch_id, store_id, kind, payload) VALUES (b.id, b.store_id, 'local_antes', jsonb_build_object(
    'aparelhos', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM (
        SELECT dd.id, dd.model, dd.storage, dd.imei1, dd.imei2, dd.serial_number, dd.status, dd.sale_price, dd.external_ref, c.purchase_cost
          FROM devices dd LEFT JOIN device_costs c ON c.device_id = dd.id
         WHERE dd.store_id = b.store_id AND (dd.external_ref LIKE 'mp:%' OR dd.id IN (
           SELECT (x->>'localId')::uuid FROM jsonb_array_elements(b.plan->'lines') x WHERE x->>'kind' = 'aparelho' AND x->>'localId' IS NOT NULL))) x),
    'acessorios', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM (
        SELECT aa.id, aa.name, aa.sku, aa.quantity, aa.sale_price, aa.external_ref, aa.archived, c.unit_cost
          FROM accessories aa LEFT JOIN accessory_costs c ON c.accessory_id = aa.id
         WHERE aa.store_id = b.store_id AND (aa.external_ref LIKE 'mp:%' OR aa.id IN (
           SELECT (x->>'localId')::uuid FROM jsonb_array_elements(b.plan->'lines') x WHERE x->>'kind' = 'acessorio' AND x->>'localId' IS NOT NULL))) x)));

  FOR l IN SELECT value FROM jsonb_array_elements(b.plan->'lines') LOOP
    d := l->'data'; dec := coalesce(b.decisions->(l->>'key'), '{}'::jsonb);
    st := NULL; why := NULL; lid := NULL; dv := NULL; ac := NULL;
    price := coalesce(nullif(d->>'sale_price', '')::numeric(12,2), nullif(dec->>'price', '')::numeric(12,2));
    IF price IS NOT NULL AND price <= 0 THEN price := NULL; END IF; -- preço ausente nunca vira R$ 0,00
    cost := nullif(d->>'cost', '')::numeric(12,2);
    BEGIN
      IF l->>'action' = 'revisao' THEN
        st := 'pendente'; why := coalesce(l->>'reason', 'Em revisão.');

      ELSIF l->>'kind' = 'aparelho' THEN
        SELECT count(*) INTO n FROM devices x WHERE x.store_id = b.store_id AND (
             x.external_ref = d->>'external_ref'
          OR x.id IN (SELECT device_id FROM device_imeis WHERE store_id = b.store_id AND imei IN (nullif(d->>'imei1', ''), nullif(d->>'imei2', '')))
          OR (nullif(d->>'serial_number', '') IS NOT NULL AND upper(x.serial_number) = upper(d->>'serial_number')));
        IF n > 1 THEN
          st := 'pendente'; why := 'IMEI ou número de série em mais de um aparelho do Gestão MLI.';
        ELSIF n = 1 THEN
          SELECT * INTO dv FROM devices x WHERE x.store_id = b.store_id AND (
               x.external_ref = d->>'external_ref'
            OR x.id IN (SELECT device_id FROM device_imeis WHERE store_id = b.store_id AND imei IN (nullif(d->>'imei1', ''), nullif(d->>'imei2', '')))
            OR (nullif(d->>'serial_number', '') IS NOT NULL AND upper(x.serial_number) = upper(d->>'serial_number'))) FOR UPDATE;
          lid := dv.id;
          IF NOT (dv.status::text = ANY (stock_status)) THEN
            st := 'pendente'; why := 'Aparelho já vendido ou devolvido no Gestão MLI.';
          ELSE
            UPDATE devices SET external_ref = coalesce(external_ref, d->>'external_ref'), sale_price = coalesce(sale_price, price) WHERE id = dv.id;
            IF cost IS NOT NULL AND NOT EXISTS (SELECT 1 FROM device_costs WHERE device_id = dv.id) THEN
              INSERT INTO device_costs (device_id, store_id, purchase_cost) VALUES (dv.id, b.store_id, cost); END IF;
            st := 'conciliado';
          END IF;
        ELSE
          INSERT INTO devices (store_id, category, model, storage, color, imei1, imei2, serial_number, condition, battery_health,
                               notes, origin_name, acquired_at, sale_price, status, external_ref)
          VALUES (b.store_id, coalesce(nullif(d->>'category', ''), 'iPhone'), left(d->>'model', 200), nullif(d->>'storage', ''), nullif(d->>'color', ''),
                  nullif(d->>'imei1', ''), nullif(d->>'imei2', ''), nullif(d->>'serial_number', ''), (d->>'condition')::device_condition,
                  CASE WHEN coalesce(d->>'battery_health', '') ~ '^\d{1,3}$' AND (d->>'battery_health')::int BETWEEN 1 AND 100 THEN (d->>'battery_health')::int END,
                  left(d->>'notes', 1000), 'Mercado Phone (migração)', nullif(d->>'acquired_at', '')::date, price, 'disponivel', d->>'external_ref')
          RETURNING id INTO lid;
          IF cost IS NOT NULL THEN INSERT INTO device_costs (device_id, store_id, purchase_cost) VALUES (lid, b.store_id, cost); END IF;
          UPDATE device_movements SET note = tag WHERE device_id = lid AND from_status IS NULL;
          st := 'importado';
        END IF;

      ELSE -- acessório
        q := (d->>'quantity')::int;
        IF q IS NULL OR q < 0 THEN RAISE EXCEPTION 'Quantidade inválida.'; END IF;
        SELECT * INTO ac FROM accessories WHERE store_id = b.store_id AND external_ref = d->>'external_ref' FOR UPDATE;
        IF ac.id IS NULL AND l->>'action' = 'existente' THEN
          SELECT * INTO ac FROM accessories WHERE id = (l->>'localId')::uuid AND store_id = b.store_id FOR UPDATE; END IF;

        IF l->>'action' = 'criar' THEN
          IF ac.id IS NOT NULL THEN
            lid := ac.id; st := 'conciliado'; why := 'Já importado antes (mesmo código do Mercado Phone); saldo não alterado.';
          ELSE
            INSERT INTO accessories (store_id, name, sku, quantity, sale_price, category, description, external_ref)
            VALUES (b.store_id, left(d->>'name', 200), nullif(d->>'sku', ''), 0, price, nullif(d->>'category', ''), nullif(d->>'description', ''), d->>'external_ref')
            RETURNING id INTO lid;
            PERFORM set_config('product.reason', tag, true); PERFORM set_config('product.sale_id', '', true);
            UPDATE accessories SET quantity = q WHERE id = lid;
            PERFORM set_config('product.reason', '', true);
            IF cost IS NOT NULL THEN INSERT INTO accessory_costs (accessory_id, store_id, unit_cost) VALUES (lid, b.store_id, cost); END IF;
            st := 'importado';
          END IF;
        ELSIF ac.id IS NULL THEN
          st := 'pendente'; why := 'O cadastro do Gestão MLI desta linha não existe mais.';
        ELSE
          lid := ac.id;
          IF dec->>'choice' IS NULL THEN
            st := 'pendente'; why := 'Aguardando sua decisão: mesmas unidades ou manter o saldo do Gestão MLI.';
          ELSIF dec->>'choice' = 'manter' THEN
            st := 'mantido'; why := 'Saldo do Gestão MLI mantido por decisão do dono.';
          ELSIF ac.archived THEN
            st := 'pendente'; why := 'Produto arquivado no Gestão MLI; reative antes de ajustar.';
          ELSIF ac.quantity IS DISTINCT FROM (l->>'localQty')::int THEN
            st := 'pendente'; why := format('O saldo do Gestão MLI mudou desde a prévia (era %s, agora %s).', l->>'localQty', ac.quantity);
          ELSE
            IF ac.quantity <> q THEN
              PERFORM set_config('product.reason', tag, true); PERFORM set_config('product.sale_id', '', true);
              UPDATE accessories SET quantity = q WHERE id = ac.id;
              PERFORM set_config('product.reason', '', true);
              st := 'ajustado'; why := format('Saldo %s → %s.', ac.quantity, q);
            ELSE
              st := 'conciliado';
            END IF;
            UPDATE accessories SET external_ref = coalesce(external_ref, d->>'external_ref'), sale_price = coalesce(sale_price, price), sku = coalesce(sku, nullif(d->>'sku', '')) WHERE id = ac.id;
            IF cost IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accessory_costs WHERE accessory_id = ac.id) THEN
              INSERT INTO accessory_costs (accessory_id, store_id, unit_cost) VALUES (ac.id, b.store_id, cost); END IF;
          END IF;
        END IF;
      END IF;
    EXCEPTION WHEN others THEN
      st := 'pendente'; why := 'Não foi possível gravar: ' || SQLERRM; lid := NULL;
    END;
    res := res || jsonb_build_array(jsonb_build_object('key', l->>'key', 'kind', l->>'kind', 'label', l->>'label',
      'units', (l->>'units')::int, 'status', st, 'reason', why, 'localId', lid, 'priceMissing', price IS NULL));
  END LOOP;

  UPDATE stock_migration_batches SET status = 'aplicada', applied_by = auth.uid(), applied_at = now(),
    result = jsonb_build_object('lines', res, 'totais', (
      SELECT jsonb_build_object(
        'origem', coalesce(sum((r->>'units')::int), 0),
        'importadas', coalesce(sum((r->>'units')::int) FILTER (WHERE r->>'status' = 'importado'), 0),
        'conciliadas', coalesce(sum((r->>'units')::int) FILTER (WHERE r->>'status' IN ('conciliado','ajustado')), 0),
        'mantidas', coalesce(sum((r->>'units')::int) FILTER (WHERE r->>'status' = 'mantido'), 0),
        'pendentes', coalesce(sum((r->>'units')::int) FILTER (WHERE r->>'status' = 'pendente'), 0),
        'precoPendente', count(*) FILTER (WHERE (r->>'priceMissing')::boolean AND r->>'status' IN ('importado','conciliado','ajustado')))
      FROM jsonb_array_elements(res) r))
  WHERE id = b.id RETURNING * INTO b;
  RETURN b.result || jsonb_build_object('replayed', false);
END $$;

-- Conclusão: só depois da conferência do dono. A partir daqui o Gestão MLI é a fonte oficial do estoque.
CREATE OR REPLACE FUNCTION public.stock_migration_conclude(_batch_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE b stock_migration_batches%ROWTYPE;
BEGIN
  SELECT * INTO b FROM stock_migration_batches WHERE id = _batch_id;
  IF NOT FOUND OR auth.uid() IS NULL OR NOT public.is_store_owner(b.store_id) THEN RAISE EXCEPTION 'Migração não encontrada.'; END IF;
  IF b.status = 'concluida' THEN RETURN; END IF;
  IF b.status <> 'aplicada' THEN RAISE EXCEPTION 'Faça a virada antes de concluir.'; END IF;
  UPDATE stock_migration_batches SET status = 'concluida', concluded_by = auth.uid(), concluded_at = now() WHERE id = _batch_id;
  INSERT INTO stock_migration_settings (store_id, migrated_batch_id, updated_by) VALUES (b.store_id, b.id, auth.uid())
  ON CONFLICT (store_id) DO UPDATE SET migrated_batch_id = EXCLUDED.migrated_batch_id, updated_by = EXCLUDED.updated_by, updated_at = now();
END $$;

-- Liga/desliga a consulta de estoque ao Mercado Phone desta loja (desligar só depois da virada concluída).
CREATE OR REPLACE FUNCTION public.stock_migration_set_stock_query(_store_id uuid, _enabled boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_store_owner(_store_id) THEN RAISE EXCEPTION 'Só o dono da loja altera a integração.'; END IF;
  IF NOT _enabled AND NOT EXISTS (SELECT 1 FROM stock_migration_batches WHERE store_id = _store_id AND status = 'concluida') THEN
    RAISE EXCEPTION 'Conclua a virada do estoque antes de desligar a consulta ao Mercado Phone.'; END IF;
  INSERT INTO stock_migration_settings (store_id, stock_query_enabled, updated_by) VALUES (_store_id, _enabled, auth.uid())
  ON CONFLICT (store_id) DO UPDATE SET stock_query_enabled = EXCLUDED.stock_query_enabled, updated_by = EXCLUDED.updated_by, updated_at = now();
END $$;

REVOKE ALL ON FUNCTION public.stock_migration_save_preview(uuid, text, timestamptz, text, jsonb, jsonb, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stock_migration_approve(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stock_migration_apply(uuid, text, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stock_migration_conclude(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stock_migration_set_stock_query(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_migration_save_preview(uuid, text, timestamptz, text, jsonb, jsonb, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_migration_approve(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_migration_apply(uuid, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_migration_conclude(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_migration_set_stock_query(uuid, boolean) TO authenticated;
