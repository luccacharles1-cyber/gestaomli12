-- Importação de estoque e de vendas por PDF (relatórios e recibos exportados do Mercado Phone).
-- Vendas: reaproveita o histórico do XLS (sale_history_imports / historical_sales), que já aparece no
-- Dashboard na data original e nunca mexe em estoque, caixa, contas a receber ou notificações.
--   - sale_history_imports.file_kind = 'xls' | 'pdf' (o lote guarda arquivo, usuário, data e totais)
--   - duplicada também quando o ID da venda já entrou pela API (mercado_phone_imports)
--   - no PDF, venda parecida já no histórico (mesma data, cliente e total) só entra com nota de revisão
--   - custo do item, quando o PDF traz, fica em historical_sale_item_costs (só quem vê custos lê)
-- Estoque: stock_pdf_import grava aparelhos e acessórios pelas regras atuais (movimentos de saldo com
-- motivo, histórico de status, custos separados), sem apagar dado válido com campo vazio, e lembra cada
-- linha aplicada por arquivo (stock_pdf_import_lines) para reenviar sem duplicar.

-- ============ Vendas ============
ALTER TABLE public.sale_history_imports
  ADD COLUMN IF NOT EXISTS file_kind text NOT NULL DEFAULT 'xls' CHECK (file_kind IN ('xls','pdf')),
  ADD COLUMN IF NOT EXISTS results jsonb;

CREATE TABLE public.historical_sale_item_costs (
  item_id uuid PRIMARY KEY REFERENCES public.historical_sale_items(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  unit_cost numeric(12,2) NOT NULL CHECK (unit_cost >= 0)
);
GRANT SELECT ON public.historical_sale_item_costs TO authenticated;
GRANT ALL ON public.historical_sale_item_costs TO service_role;
ALTER TABLE public.historical_sale_item_costs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "cost viewers read historical item costs" ON public.historical_sale_item_costs FOR SELECT TO authenticated
  USING (public.has_store_permission(store_id, 'view_costs'));

-- Prévia: além do que já mostrava, diz se o ID da venda já entrou pela API e se há venda parecida no histórico.
CREATE OR REPLACE FUNCTION public.sale_history_preview(_store_id uuid, _sales jsonb)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _out jsonb := '[]'::jsonb; _s jsonb; _i int := 0; _fp text; _imeis text[]; _pkey text; _total numeric(12,2);
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_store_permission(_store_id, 'manage_team') THEN
    RAISE EXCEPTION 'Sem permissão para importar vendas nesta loja.'; END IF;
  IF jsonb_typeof(_sales) IS DISTINCT FROM 'array' OR jsonb_array_length(_sales) > 5000 THEN
    RAISE EXCEPTION 'Lista de vendas inválida.'; END IF;
  FOR _s IN SELECT value FROM jsonb_array_elements(_sales) LOOP
    _fp := public.sale_history_fingerprint(_s);
    _imeis := public.sale_history_imeis(_s);
    _pkey := public.wa_phone_key(_s->>'client_phone');
    SELECT coalesce(sum((i->>'unit_price')::numeric(12,2) * coalesce((i->>'quantity')::int, 1)), 0) - coalesce(nullif(_s->>'discount', '')::numeric(12,2), 0)
      INTO _total FROM jsonb_array_elements(coalesce(_s->'items', '[]'::jsonb)) i;
    _out := _out || jsonb_build_array(jsonb_build_object(
      'index', _i,
      'fingerprint', _fp,
      'duplicate', EXISTS (SELECT 1 FROM historical_sales h WHERE h.store_id = _store_id AND h.source = 'mercado_phone'
                     AND (h.fingerprint = _fp OR (nullif(_s->>'source_sale_id', '') IS NOT NULL AND h.source_sale_id = _s->>'source_sale_id'))),
      'imported_by_api', coalesce(_s->>'source_sale_id', '') ~ '^\d{1,18}$' AND EXISTS (SELECT 1 FROM mercado_phone_imports m
                     WHERE m.store_id = _store_id AND m.remote_id = (_s->>'source_sale_id')::bigint AND m.status = 'importada'),
      'similar_in_history', (SELECT count(*) FROM historical_sales h WHERE h.store_id = _store_id AND h.fingerprint <> _fp
                     AND h.sold_on::text = _s->>'sold_on' AND h.total = _total
                     AND upper(btrim(h.client_name)) = upper(btrim(regexp_replace(coalesce(_s->>'client_name', ''), '\s+', ' ', 'g')))),
      'imeis_sold_in_gestao', (SELECT coalesce(jsonb_agg(DISTINCT x.imei), '[]'::jsonb) FROM (
          SELECT CASE WHEN d.imei1 = ANY(_imeis) THEN d.imei1 ELSE d.imei2 END AS imei
          FROM devices d JOIN sale_items si ON si.device_id = d.id JOIN sales s ON s.id = si.sale_id
          WHERE d.store_id = _store_id AND s.status = 'concluida' AND (d.imei1 = ANY(_imeis) OR d.imei2 = ANY(_imeis))) x),
      'imeis_in_history', (SELECT coalesce(jsonb_agg(DISTINCT hi.imei), '[]'::jsonb)
          FROM historical_sale_items hi JOIN historical_sales h ON h.id = hi.historical_sale_id
          WHERE hi.store_id = _store_id AND hi.imei = ANY(_imeis) AND h.fingerprint <> _fp),
      'imeis_in_stock', (SELECT coalesce(jsonb_agg(jsonb_build_object('imei', CASE WHEN d.imei1 = ANY(_imeis) THEN d.imei1 ELSE d.imei2 END, 'status', d.status)), '[]'::jsonb)
          FROM devices d WHERE d.store_id = _store_id AND (d.imei1 = ANY(_imeis) OR d.imei2 = ANY(_imeis))
            AND NOT EXISTS (SELECT 1 FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE si.device_id = d.id AND s.status = 'concluida')),
      'client_matches', CASE WHEN _pkey IS NULL THEN 0 ELSE (SELECT count(*) FROM clients c WHERE c.store_id = _store_id AND public.wa_phone_key(c.whatsapp) = _pkey) END
    ));
    _i := _i + 1;
  END LOOP;
  RETURN _out;
END $function$;

-- Gravação (mesmas regras do XLS) + tipo de arquivo, ID da API, venda parecida (PDF), custo do item e
-- o resultado de cada venda do lote (o que entrou, o que era duplicada, o que ficou para revisão).
CREATE OR REPLACE FUNCTION public.sale_history_import(_store_id uuid, _file jsonb, _sales jsonb, _client_token text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _imp public.sale_history_imports%ROWTYPE;
  _s jsonb; _it jsonb; _fp text; _imeis text[]; _pkey text; _date date; _hid uuid; _iid uuid; _client uuid; _n int; _pos int; _idx int := -1;
  _items_total numeric(12,2); _discount numeric(12,2); _review text; _kind text; _can_cost boolean;
  _imported int := 0; _dups int := 0; _skipped int := 0; _sum numeric(12,2) := 0; _results jsonb := '[]'::jsonb;
BEGIN
  IF _uid IS NULL OR NOT public.has_store_permission(_store_id, 'manage_team') THEN
    RAISE EXCEPTION 'Sem permissão para importar vendas nesta loja.'; END IF;
  IF coalesce(length(_client_token), 0) NOT BETWEEN 16 AND 100 THEN RAISE EXCEPTION 'Identificador da importação inválido.'; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  SELECT * INTO _imp FROM sale_history_imports WHERE store_id = _store_id AND client_token = _client_token;
  IF FOUND THEN
    RETURN jsonb_build_object('import_id', _imp.id, 'imported', _imp.imported, 'duplicates', _imp.duplicates,
      'skipped', _imp.skipped, 'imported_total', _imp.imported_total, 'results', coalesce(_imp.results, '[]'::jsonb), 'replayed', true);
  END IF;
  IF jsonb_typeof(_sales) IS DISTINCT FROM 'array' OR jsonb_array_length(_sales) NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION 'Lista de vendas inválida.'; END IF;
  IF coalesce(btrim(_file->>'name'), '') = '' OR coalesce(_file->>'sha256', '') !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Arquivo inválido.'; END IF;
  _kind := CASE WHEN _file->>'kind' = 'pdf' THEN 'pdf' ELSE 'xls' END;
  _can_cost := public.has_store_permission(_store_id, 'view_costs');

  INSERT INTO sale_history_imports (store_id, source, file_name, file_sha256, sheet_total, sales_in_file, client_token, created_by, file_kind)
  VALUES (_store_id, 'mercado_phone', left(btrim(_file->>'name'), 255), _file->>'sha256',
          nullif(_file->>'sheet_total', '')::numeric(12,2), coalesce((_file->>'sales_in_file')::int, jsonb_array_length(_sales)),
          _client_token, _uid, _kind)
  RETURNING * INTO _imp;

  FOR _s IN SELECT value FROM jsonb_array_elements(_sales) LOOP
    _idx := _idx + 1;
    -- Validação da venda (qualquer erro cancela o lote inteiro).
    BEGIN _date := (_s->>'sold_on')::date;
    EXCEPTION WHEN others THEN RAISE EXCEPTION 'Data de venda inválida: %.', left(coalesce(_s->>'sold_on', ''), 20); END;
    IF _date IS NULL OR _date < date '2000-01-01' OR _date > (now() AT TIME ZONE 'America/Sao_Paulo')::date THEN
      RAISE EXCEPTION 'Data de venda fora do período aceito: %.', _date; END IF;
    IF coalesce(btrim(_s->>'client_name'), '') = '' THEN RAISE EXCEPTION 'Venda de % sem nome de cliente.', _date; END IF;
    IF jsonb_typeof(_s->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(_s->'items') NOT BETWEEN 1 AND 500 THEN
      RAISE EXCEPTION 'Venda de % sem itens.', _date; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(_s->'items') i WHERE
         coalesce(btrim(i->>'description'), '') = ''
         OR coalesce(i->>'kind', '') NOT IN ('aparelho', 'produto')
         OR (i->>'unit_price') IS NULL OR (i->>'unit_price')::numeric < 0
         OR coalesce((i->>'quantity')::int, 1) NOT BETWEEN 1 AND 1000
         OR (nullif(i->>'unit_cost', '') IS NOT NULL AND (i->>'unit_cost')::numeric < 0)
         OR (nullif(i->>'imei', '') IS NOT NULL AND i->>'imei' !~ '^\d{15}$')) THEN
      RAISE EXCEPTION 'Venda de % com item inválido.', _date; END IF;
    SELECT coalesce(sum((i->>'unit_price')::numeric(12,2) * coalesce((i->>'quantity')::int, 1)), 0)
      INTO _items_total FROM jsonb_array_elements(_s->'items') i;
    _discount := coalesce(nullif(_s->>'discount', '')::numeric(12,2), 0);
    IF _discount < 0 OR _discount > _items_total THEN RAISE EXCEPTION 'Venda de % com desconto inválido.', _date; END IF;

    _fp := public.sale_history_fingerprint(_s);
    _imeis := public.sale_history_imeis(_s);
    _pkey := public.wa_phone_key(_s->>'client_phone');

    -- Duplicadas: já no histórico, já trazida pela API, ou IMEI já vendido numa venda concluída do Gestão.
    IF EXISTS (SELECT 1 FROM historical_sales h WHERE h.store_id = _store_id AND h.source = 'mercado_phone'
                 AND (h.fingerprint = _fp OR (nullif(_s->>'source_sale_id', '') IS NOT NULL AND h.source_sale_id = _s->>'source_sale_id')))
       OR (coalesce(_s->>'source_sale_id', '') ~ '^\d{1,18}$' AND EXISTS (SELECT 1 FROM mercado_phone_imports m
                 WHERE m.store_id = _store_id AND m.remote_id = (_s->>'source_sale_id')::bigint AND m.status = 'importada'))
       OR EXISTS (SELECT 1 FROM devices d JOIN sale_items si ON si.device_id = d.id JOIN sales s ON s.id = si.sale_id
                 WHERE d.store_id = _store_id AND s.status = 'concluida' AND (d.imei1 = ANY(_imeis) OR d.imei2 = ANY(_imeis))) THEN
      _dups := _dups + 1;
      _results := _results || jsonb_build_array(jsonb_build_object('index', _idx, 'status', 'duplicada'));
      CONTINUE;
    END IF;

    -- Revisão obrigatória: IMEI em outra venda do histórico ou no estoque; no PDF, venda parecida já no histórico.
    _review := nullif(left(btrim(coalesce(_s->>'review_note', '')), 1000), '');
    IF _review IS NULL AND (
         EXISTS (SELECT 1 FROM historical_sale_items hi WHERE hi.store_id = _store_id AND hi.imei = ANY(_imeis))
      OR EXISTS (SELECT 1 FROM devices d WHERE d.store_id = _store_id AND (d.imei1 = ANY(_imeis) OR d.imei2 = ANY(_imeis)))
      OR (_kind = 'pdf' AND EXISTS (SELECT 1 FROM historical_sales h WHERE h.store_id = _store_id AND h.sold_on = _date
             AND h.total = _items_total - _discount
             AND upper(btrim(h.client_name)) = upper(btrim(regexp_replace(_s->>'client_name', '\s+', ' ', 'g')))))) THEN
      _skipped := _skipped + 1;
      _results := _results || jsonb_build_array(jsonb_build_object('index', _idx, 'status', 'revisao'));
      CONTINUE;
    END IF;

    _client := NULL;
    IF _pkey IS NOT NULL THEN
      SELECT count(*) INTO _n FROM clients c WHERE c.store_id = _store_id AND public.wa_phone_key(c.whatsapp) = _pkey;
      IF _n = 1 THEN SELECT id INTO _client FROM clients c WHERE c.store_id = _store_id AND public.wa_phone_key(c.whatsapp) = _pkey; END IF;
    END IF;

    INSERT INTO historical_sales (store_id, import_id, source, source_sale_id, fingerprint, sold_on, client_name, client_phone_key,
      client_id, seller_name, channel, lead_source, payment_method, items_total, discount, total, review_note)
    VALUES (_store_id, _imp.id, 'mercado_phone', nullif(btrim(coalesce(_s->>'source_sale_id', '')), ''), _fp, _date,
      left(btrim(regexp_replace(_s->>'client_name', '\s+', ' ', 'g')), 200), _pkey, _client,
      nullif(left(btrim(coalesce(_s->>'seller_name', '')), 120), ''), nullif(left(btrim(coalesce(_s->>'channel', '')), 120), ''),
      nullif(left(btrim(coalesce(_s->>'lead_source', '')), 120), ''), nullif(left(btrim(coalesce(_s->>'payment_method', '')), 200), ''),
      _items_total, _discount, _items_total - _discount, _review)
    RETURNING id INTO _hid;

    _pos := 0;
    FOR _it IN SELECT value FROM jsonb_array_elements(_s->'items') LOOP
      _pos := _pos + 1;
      INSERT INTO historical_sale_items (store_id, historical_sale_id, position, source_lines, kind, product_type, description, imei,
        condition, battery_health, quantity, unit_price, stock_entry_date, device_id)
      VALUES (_store_id, _hid, _pos,
        coalesce((SELECT array_agg(x::int) FROM jsonb_array_elements_text(coalesce(_it->'lines', '[]'::jsonb)) x WHERE x ~ '^\d{1,7}$'), '{}'),
        _it->>'kind', nullif(left(btrim(coalesce(_it->>'product_type', '')), 60), ''), left(btrim(_it->>'description'), 300),
        nullif(_it->>'imei', ''), nullif(left(btrim(coalesce(_it->>'condition', '')), 30), ''),
        CASE WHEN coalesce(_it->>'battery_health', '') ~ '^\d{1,3}$' AND (_it->>'battery_health')::int <= 100 THEN (_it->>'battery_health')::int END,
        coalesce((_it->>'quantity')::int, 1), (_it->>'unit_price')::numeric(12,2),
        CASE WHEN coalesce(_it->>'stock_entry_date', '') ~ '^\d{4}-\d{2}-\d{2}$' THEN (_it->>'stock_entry_date')::date END,
        (SELECT d.id FROM devices d WHERE d.store_id = _store_id AND nullif(_it->>'imei', '') IS NOT NULL
           AND (d.imei1 = _it->>'imei' OR d.imei2 = _it->>'imei') LIMIT 1))
      RETURNING id INTO _iid;
      IF _can_cost AND nullif(_it->>'unit_cost', '') IS NOT NULL THEN
        INSERT INTO historical_sale_item_costs (item_id, store_id, unit_cost) VALUES (_iid, _store_id, (_it->>'unit_cost')::numeric(12,2));
      END IF;
    END LOOP;
    _imported := _imported + 1;
    _sum := _sum + _items_total - _discount;
    _results := _results || jsonb_build_array(jsonb_build_object('index', _idx, 'status', 'importada', 'id', _hid));
  END LOOP;

  UPDATE sale_history_imports SET imported = _imported, duplicates = _dups, skipped = _skipped, imported_total = _sum, results = _results WHERE id = _imp.id;
  RETURN jsonb_build_object('import_id', _imp.id, 'imported', _imported, 'duplicates', _dups, 'skipped', _skipped,
    'imported_total', _sum, 'results', _results, 'replayed', false);
END $function$;

-- ============ Estoque ============
CREATE TABLE public.stock_pdf_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  file_name text NOT NULL,
  file_sha256 text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  client_token text NOT NULL,
  lines_sent integer NOT NULL DEFAULT 0,
  imported integer NOT NULL DEFAULT 0,
  updated integer NOT NULL DEFAULT 0,
  ignored integer NOT NULL DEFAULT 0,
  errors integer NOT NULL DEFAULT 0,
  results jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, client_token)
);
CREATE TABLE public.stock_pdf_import_lines (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  file_sha256 text NOT NULL,
  line_key text NOT NULL,
  import_id uuid NOT NULL REFERENCES public.stock_pdf_imports(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('aparelho','acessorio')),
  local_id uuid,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, file_sha256, line_key)
);
GRANT SELECT ON public.stock_pdf_imports, public.stock_pdf_import_lines TO authenticated;
GRANT ALL ON public.stock_pdf_imports, public.stock_pdf_import_lines TO service_role;
ALTER TABLE public.stock_pdf_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_pdf_import_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY "inventory read stock pdf imports" ON public.stock_pdf_imports FOR SELECT TO authenticated USING (public.has_store_permission(store_id, 'manage_inventory'));
CREATE POLICY "inventory read stock pdf lines" ON public.stock_pdf_import_lines FOR SELECT TO authenticated USING (public.has_store_permission(store_id, 'manage_inventory'));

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
        IF coalesce(r->>'imei', '') = '' AND coalesce(r->>'serial', '') = '' THEN
          st := 'pendente'; why := 'Aparelho sem IMEI nem número de série.';
        ELSIF nullif(r->>'imei', '') IS NOT NULL AND r->>'imei' !~ '^\d{15}$' THEN
          st := 'pendente'; why := 'IMEI precisa ter 15 dígitos.';
        ELSE
          SELECT count(*) INTO n FROM devices d WHERE d.store_id = _store_id AND (
               (nullif(r->>'external_ref', '') IS NOT NULL AND d.external_ref = r->>'external_ref')
            OR (nullif(r->>'imei', '') IS NOT NULL AND (d.imei1 = r->>'imei' OR d.imei2 = r->>'imei'))
            OR (nullif(r->>'serial', '') IS NOT NULL AND upper(d.serial_number) = upper(r->>'serial')));
          IF n > 1 THEN
            st := 'pendente'; why := 'IMEI, série ou código em mais de um aparelho do Gestão MLI.';
          ELSIF n = 1 THEN
            SELECT * INTO dv FROM devices d WHERE d.store_id = _store_id AND (
                 (nullif(r->>'external_ref', '') IS NOT NULL AND d.external_ref = r->>'external_ref')
              OR (nullif(r->>'imei', '') IS NOT NULL AND (d.imei1 = r->>'imei' OR d.imei2 = r->>'imei'))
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
                battery_health = coalesce(battery_health, CASE WHEN coalesce(r->>'battery', '') ~ '^\d{1,3}$' AND (r->>'battery')::int BETWEEN 1 AND 100 THEN (r->>'battery')::int END),
                sale_price = coalesce(sale_price, price),
                external_ref = coalesce(external_ref, nullif(r->>'external_ref', ''))
              WHERE id = dv.id;
              IF cost IS NOT NULL AND NOT EXISTS (SELECT 1 FROM device_costs WHERE device_id = dv.id) THEN
                INSERT INTO device_costs (device_id, store_id, purchase_cost) VALUES (dv.id, _store_id, cost); END IF;
              st := 'atualizado'; why := 'Já cadastrado: só campos vazios foram completados.';
            END IF;
          ELSE
            INSERT INTO devices (store_id, category, model, storage, color, imei1, serial_number, condition, battery_health,
                                 notes, origin_name, sale_price, status, external_ref)
            VALUES (_store_id, coalesce(nullif(r->>'category', ''), 'iPhone'), left(btrim(r->>'model'), 200), nullif(r->>'storage', ''), nullif(r->>'color', ''),
                    nullif(r->>'imei', ''), nullif(r->>'serial', ''),
                    CASE WHEN r->>'condition' IN ('novo','seminovo') THEN (r->>'condition')::device_condition ELSE 'seminovo'::device_condition END,
                    CASE WHEN coalesce(r->>'battery', '') ~ '^\d{1,3}$' AND (r->>'battery')::int BETWEEN 1 AND 100 THEN (r->>'battery')::int END,
                    nullif(left(coalesce(r->>'notes', ''), 1000), ''), 'Importação PDF', price, 'disponivel', nullif(r->>'external_ref', ''))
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
