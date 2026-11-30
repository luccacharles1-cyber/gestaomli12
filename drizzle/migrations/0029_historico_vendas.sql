-- Histórico de vendas importado de planilha (primeira origem: XLS exportado pelo Mercado Phone).
-- O histórico vive em tabelas próprias e NUNCA grava em sales, sale_items, sale_payments, sale_trade_ins,
-- financial_entries, devices, accessories ou clients: estoque, caixa, contas a receber e comissões ficam como estão.
-- Leitura: membros da loja (RLS). Escrita: só pelas funções abaixo, com permissão de dono ou "Gerenciar equipe".

CREATE TABLE public.sale_history_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source = 'mercado_phone'),
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  file_sha256 text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  sheet_total numeric(12,2),
  sales_in_file integer NOT NULL CHECK (sales_in_file >= 0),
  imported integer NOT NULL DEFAULT 0,
  duplicates integer NOT NULL DEFAULT 0,
  skipped integer NOT NULL DEFAULT 0,
  imported_total numeric(12,2) NOT NULL DEFAULT 0,
  client_token text NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  undone_by uuid,
  UNIQUE (store_id, client_token)
);

CREATE TABLE public.historical_sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  import_id uuid NOT NULL REFERENCES public.sale_history_imports(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source = 'mercado_phone'),
  source_sale_id text,                        -- ID original da venda, quando a exportação trouxer
  fingerprint text NOT NULL,                  -- calculada no banco a partir dos dados da venda
  sold_on date NOT NULL,
  client_name text NOT NULL,
  client_phone_key text,                      -- 55 + DDD + 8 dígitos (wa_phone_key)
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL, -- só quando 1 cliente tem esse telefone
  seller_name text,
  channel text,
  lead_source text,                           -- coluna "Tipo Venda" do Mercado Phone (origem do cliente)
  payment_method text,                        -- NULL = não informada na planilha
  items_total numeric(12,2) NOT NULL CHECK (items_total >= 0),
  discount numeric(12,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  total numeric(12,2) NOT NULL CHECK (total >= 0),
  review_note text,                           -- motivo aceito na revisão, quando houve
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (total = items_total - discount)
);
CREATE UNIQUE INDEX historical_sales_source_id ON public.historical_sales (store_id, source, source_sale_id) WHERE source_sale_id IS NOT NULL;
CREATE UNIQUE INDEX historical_sales_fingerprint ON public.historical_sales (store_id, source, fingerprint);
CREATE INDEX historical_sales_store_date ON public.historical_sales (store_id, sold_on DESC);
CREATE INDEX historical_sales_import ON public.historical_sales (import_id);

CREATE TABLE public.historical_sale_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  historical_sale_id uuid NOT NULL REFERENCES public.historical_sales(id) ON DELETE CASCADE,
  position integer NOT NULL,
  source_lines integer[] NOT NULL DEFAULT '{}',
  kind text NOT NULL CHECK (kind IN ('aparelho','produto')),
  product_type text,
  description text NOT NULL,
  imei text CHECK (imei ~ '^\d{15}$'),
  condition text,
  battery_health integer CHECK (battery_health BETWEEN 0 AND 100),
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 1000),
  unit_price numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  stock_entry_date date,
  device_id uuid REFERENCES public.devices(id) ON DELETE SET NULL  -- só referência; o aparelho não é alterado
);
CREATE INDEX historical_sale_items_sale ON public.historical_sale_items (historical_sale_id);
CREATE INDEX historical_sale_items_imei ON public.historical_sale_items (store_id, imei) WHERE imei IS NOT NULL;

GRANT SELECT ON public.sale_history_imports, public.historical_sales, public.historical_sale_items TO authenticated;
GRANT ALL ON public.sale_history_imports, public.historical_sales, public.historical_sale_items TO service_role;
ALTER TABLE public.sale_history_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.historical_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.historical_sale_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY "members read sale history imports" ON public.sale_history_imports FOR SELECT TO authenticated USING (public.is_store_member(store_id));
CREATE POLICY "members read historical sales" ON public.historical_sales FOR SELECT TO authenticated USING (public.is_store_member(store_id));
CREATE POLICY "members read historical sale items" ON public.historical_sale_items FOR SELECT TO authenticated USING (public.is_store_member(store_id));

-- Impressão digital da venda: mesma venda exportada de novo => mesmo valor. Ordem dos itens não importa.
CREATE OR REPLACE FUNCTION public.sale_history_fingerprint(_s jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT md5(concat_ws('|',
    _s->>'sold_on',
    upper(btrim(regexp_replace(coalesce(_s->>'client_name', ''), '\s+', ' ', 'g'))),
    coalesce(public.wa_phone_key(_s->>'client_phone'), ''),
    upper(btrim(regexp_replace(coalesce(_s->>'seller_name', ''), '\s+', ' ', 'g'))),
    upper(btrim(regexp_replace(coalesce(_s->>'channel', ''), '\s+', ' ', 'g'))),
    upper(btrim(regexp_replace(coalesce(_s->>'lead_source', ''), '\s+', ' ', 'g'))),
    (SELECT string_agg(x, '^' ORDER BY x) FROM (
       SELECT concat_ws('~',
         upper(btrim(regexp_replace(coalesce(i->>'description', ''), '\s+', ' ', 'g'))),
         coalesce(i->>'imei', ''),
         ((i->>'unit_price')::numeric(12,2))::text,
         coalesce(i->>'quantity', '1')) AS x
       FROM jsonb_array_elements(coalesce(_s->'items', '[]'::jsonb)) i) z)))
$$;

-- IMEIs (15 dígitos) de uma venda enviada.
CREATE OR REPLACE FUNCTION public.sale_history_imeis(_s jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT coalesce(array_agg(DISTINCT i->>'imei'), '{}')
  FROM jsonb_array_elements(coalesce(_s->'items', '[]'::jsonb)) i
  WHERE coalesce(i->>'imei', '') ~ '^\d{15}$'
$$;

-- Prévia: não grava nada. Para cada venda enviada, diz se já foi importada, se o IMEI já está numa venda
-- concluída do Gestão, se já está em outra venda do histórico e em que situação está no estoque.
CREATE OR REPLACE FUNCTION public.sale_history_preview(_store_id uuid, _sales jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _out jsonb := '[]'::jsonb; _s jsonb; _i int := 0; _fp text; _imeis text[]; _pkey text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_store_permission(_store_id, 'manage_team') THEN
    RAISE EXCEPTION 'Sem permissão para importar vendas nesta loja.'; END IF;
  IF jsonb_typeof(_sales) IS DISTINCT FROM 'array' OR jsonb_array_length(_sales) > 5000 THEN
    RAISE EXCEPTION 'Lista de vendas inválida.'; END IF;
  FOR _s IN SELECT value FROM jsonb_array_elements(_sales) LOOP
    _fp := public.sale_history_fingerprint(_s);
    _imeis := public.sale_history_imeis(_s);
    _pkey := public.wa_phone_key(_s->>'client_phone');
    _out := _out || jsonb_build_array(jsonb_build_object(
      'index', _i,
      'fingerprint', _fp,
      'duplicate', EXISTS (SELECT 1 FROM historical_sales h WHERE h.store_id = _store_id AND h.source = 'mercado_phone'
                     AND (h.fingerprint = _fp OR (nullif(_s->>'source_sale_id', '') IS NOT NULL AND h.source_sale_id = _s->>'source_sale_id'))),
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
END $$;

-- Gravação: idempotente por _client_token, em série por loja. Pula duplicadas (mesma impressão digital, mesmo ID
-- original ou IMEI já vendido no Gestão) e exige review_note quando o IMEI já está em outra venda do histórico ou
-- em um aparelho do estoque. Liga o cliente só quando exatamente 1 cliente da loja tem o telefone.
CREATE OR REPLACE FUNCTION public.sale_history_import(_store_id uuid, _file jsonb, _sales jsonb, _client_token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  _uid uuid := auth.uid();
  _imp public.sale_history_imports%ROWTYPE;
  _s jsonb; _it jsonb; _fp text; _imeis text[]; _pkey text; _date date; _hid uuid; _client uuid; _n int; _pos int;
  _items_total numeric(12,2); _discount numeric(12,2); _review text;
  _imported int := 0; _dups int := 0; _skipped int := 0; _sum numeric(12,2) := 0;
BEGIN
  IF _uid IS NULL OR NOT public.has_store_permission(_store_id, 'manage_team') THEN
    RAISE EXCEPTION 'Sem permissão para importar vendas nesta loja.'; END IF;
  IF coalesce(length(_client_token), 0) NOT BETWEEN 16 AND 100 THEN RAISE EXCEPTION 'Identificador da importação inválido.'; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  SELECT * INTO _imp FROM sale_history_imports WHERE store_id = _store_id AND client_token = _client_token;
  IF FOUND THEN
    RETURN jsonb_build_object('import_id', _imp.id, 'imported', _imp.imported, 'duplicates', _imp.duplicates,
      'skipped', _imp.skipped, 'imported_total', _imp.imported_total, 'replayed', true);
  END IF;
  IF jsonb_typeof(_sales) IS DISTINCT FROM 'array' OR jsonb_array_length(_sales) NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION 'Lista de vendas inválida.'; END IF;
  IF coalesce(btrim(_file->>'name'), '') = '' OR coalesce(_file->>'sha256', '') !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Arquivo inválido.'; END IF;

  INSERT INTO sale_history_imports (store_id, source, file_name, file_sha256, sheet_total, sales_in_file, client_token, created_by)
  VALUES (_store_id, 'mercado_phone', left(btrim(_file->>'name'), 255), _file->>'sha256',
          nullif(_file->>'sheet_total', '')::numeric(12,2), coalesce((_file->>'sales_in_file')::int, jsonb_array_length(_sales)),
          _client_token, _uid)
  RETURNING * INTO _imp;

  FOR _s IN SELECT value FROM jsonb_array_elements(_sales) LOOP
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
         OR (nullif(i->>'imei', '') IS NOT NULL AND i->>'imei' !~ '^\d{15}$')) THEN
      RAISE EXCEPTION 'Venda de % com item inválido.', _date; END IF;
    SELECT coalesce(sum((i->>'unit_price')::numeric(12,2) * coalesce((i->>'quantity')::int, 1)), 0)
      INTO _items_total FROM jsonb_array_elements(_s->'items') i;
    _discount := coalesce(nullif(_s->>'discount', '')::numeric(12,2), 0);
    IF _discount < 0 OR _discount > _items_total THEN RAISE EXCEPTION 'Venda de % com desconto inválido.', _date; END IF;

    _fp := public.sale_history_fingerprint(_s);
    _imeis := public.sale_history_imeis(_s);
    _pkey := public.wa_phone_key(_s->>'client_phone');

    -- Duplicadas: já no histórico, ou IMEI já vendido numa venda concluída do Gestão.
    IF EXISTS (SELECT 1 FROM historical_sales h WHERE h.store_id = _store_id AND h.source = 'mercado_phone'
                 AND (h.fingerprint = _fp OR (nullif(_s->>'source_sale_id', '') IS NOT NULL AND h.source_sale_id = _s->>'source_sale_id')))
       OR EXISTS (SELECT 1 FROM devices d JOIN sale_items si ON si.device_id = d.id JOIN sales s ON s.id = si.sale_id
                 WHERE d.store_id = _store_id AND s.status = 'concluida' AND (d.imei1 = ANY(_imeis) OR d.imei2 = ANY(_imeis))) THEN
      _dups := _dups + 1; CONTINUE;
    END IF;

    -- Revisão obrigatória: IMEI em outra venda do histórico ou em aparelho do estoque do Gestão.
    _review := nullif(left(btrim(coalesce(_s->>'review_note', '')), 1000), '');
    IF _review IS NULL AND (
         EXISTS (SELECT 1 FROM historical_sale_items hi WHERE hi.store_id = _store_id AND hi.imei = ANY(_imeis))
      OR EXISTS (SELECT 1 FROM devices d WHERE d.store_id = _store_id AND (d.imei1 = ANY(_imeis) OR d.imei2 = ANY(_imeis)))) THEN
      _skipped := _skipped + 1; CONTINUE;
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
      nullif(left(btrim(coalesce(_s->>'lead_source', '')), 120), ''), nullif(left(btrim(coalesce(_s->>'payment_method', '')), 60), ''),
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
           AND (d.imei1 = _it->>'imei' OR d.imei2 = _it->>'imei') LIMIT 1));
    END LOOP;
    _imported := _imported + 1;
    _sum := _sum + _items_total - _discount;
  END LOOP;

  UPDATE sale_history_imports SET imported = _imported, duplicates = _dups, skipped = _skipped, imported_total = _sum WHERE id = _imp.id;
  RETURN jsonb_build_object('import_id', _imp.id, 'imported', _imported, 'duplicates', _dups, 'skipped', _skipped,
    'imported_total', _sum, 'replayed', false);
END $$;

-- Desfazer um lote: apaga só as vendas históricas daquele lote (nada mais no sistema depende delas).
CREATE OR REPLACE FUNCTION public.sale_history_undo(_import_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _imp public.sale_history_imports%ROWTYPE; _n int;
BEGIN
  SELECT * INTO _imp FROM sale_history_imports WHERE id = _import_id;
  IF NOT FOUND OR auth.uid() IS NULL OR NOT public.has_store_permission(_imp.store_id, 'manage_team') THEN
    RAISE EXCEPTION 'Importação não encontrada.'; END IF;
  PERFORM 1 FROM stores WHERE id = _imp.store_id FOR UPDATE;
  SELECT * INTO _imp FROM sale_history_imports WHERE id = _import_id;
  IF _imp.undone_at IS NOT NULL THEN RETURN 0; END IF;
  DELETE FROM historical_sales WHERE import_id = _import_id;
  GET DIAGNOSTICS _n = ROW_COUNT;
  UPDATE sale_history_imports SET undone_at = now(), undone_by = auth.uid() WHERE id = _import_id;
  RETURN _n;
END $$;

REVOKE ALL ON FUNCTION public.sale_history_preview(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sale_history_import(uuid, jsonb, jsonb, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sale_history_undo(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sale_history_preview(uuid, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sale_history_import(uuid, jsonb, jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sale_history_undo(uuid) TO authenticated, service_role;
