-- Lucro das vendas do histórico do Mercado Phone no "Lucro bruto das vendas" do Dashboard.
-- O lucro fica numa tabela própria, lida só por quem vê custos (lucro revela custo). Ele vem do próprio
-- Mercado Phone (digitado na venda importada ou lido da coluna "Lucro" de um relatório) ou, quando todos os
-- itens da venda têm custo importado, é calculado por total − custos. Venda sem nenhum dos dois fica sem
-- lucro: o Dashboard avisa quantas são e nunca estima.

CREATE TABLE public.historical_sale_profits (
  historical_sale_id uuid PRIMARY KEY REFERENCES public.historical_sales(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  profit numeric(12,2) NOT NULL,
  source text NOT NULL CHECK (source IN ('manual','relatorio','api')),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.historical_sale_profits TO authenticated;
GRANT ALL ON public.historical_sale_profits TO service_role;
ALTER TABLE public.historical_sale_profits ENABLE ROW LEVEL SECURITY;
CREATE POLICY "cost viewers read historical profits" ON public.historical_sale_profits FOR SELECT TO authenticated
  USING (public.has_store_permission(store_id, 'view_costs'));

-- Lucro de uma venda do histórico: o informado; senão total − custos, se todos os itens têm custo; senão nulo.
CREATE OR REPLACE FUNCTION public.historical_sale_profit(_id uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(
    (SELECT p.profit FROM historical_sale_profits p WHERE p.historical_sale_id = _id),
    (SELECT h.total - sum(c.unit_cost * i.quantity)
       FROM historical_sales h JOIN historical_sale_items i ON i.historical_sale_id = h.id
       LEFT JOIN historical_sale_item_costs c ON c.item_id = i.id
      WHERE h.id = _id GROUP BY h.total HAVING count(*) = count(c.item_id)));
$$;
REVOKE ALL ON FUNCTION public.historical_sale_profit(uuid) FROM PUBLIC, anon, authenticated;

-- Grava o lucro de vendas do histórico (dono ou quem gerencia a equipe, e que veja custos).
-- Cada linha encontra a venda pelo id, pelo número da venda no Mercado Phone, ou por data + cliente + total
-- (só quando há exatamente uma venda assim). Devolve o resultado de cada linha.
CREATE OR REPLACE FUNCTION public.historical_sale_set_profits(_store_id uuid, _rows jsonb, _source text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r jsonb; i int := -1; ids uuid[]; v_id uuid; v_total numeric(12,2); v_profit numeric(12,2); res jsonb := '[]'::jsonb; st text; n_ok int := 0;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_store_permission(_store_id, 'manage_team') OR NOT public.has_store_permission(_store_id, 'view_costs') THEN
    RAISE EXCEPTION 'Sem permissão para informar lucro das vendas importadas.'; END IF;
  IF _source NOT IN ('manual','relatorio') THEN RAISE EXCEPTION 'Origem inválida.'; END IF;
  IF jsonb_typeof(_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(_rows) NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'Lista inválida.'; END IF;
  FOR r IN SELECT value FROM jsonb_array_elements(_rows) LOOP
    i := i + 1; v_id := NULL; st := NULL;
    BEGIN
      v_profit := nullif(r->>'profit', '')::numeric(12,2);
    EXCEPTION WHEN others THEN v_profit := NULL; END;
    IF nullif(r->>'historical_sale_id', '') IS NOT NULL THEN
      SELECT array_agg(id) INTO ids FROM historical_sales WHERE store_id = _store_id AND id::text = r->>'historical_sale_id';
    ELSIF nullif(r->>'source_sale_id', '') IS NOT NULL THEN
      SELECT array_agg(id) INTO ids FROM historical_sales WHERE store_id = _store_id AND source_sale_id = r->>'source_sale_id';
    ELSE
      SELECT array_agg(id) INTO ids FROM historical_sales WHERE store_id = _store_id AND sold_on::text = r->>'sold_on'
        AND total = nullif(r->>'total', '')::numeric(12,2)
        AND upper(btrim(client_name)) = upper(btrim(regexp_replace(coalesce(r->>'client_name', ''), '\s+', ' ', 'g')));
    END IF;
    IF r ? 'profit' AND r->>'profit' IS NULL AND coalesce(array_length(ids, 1), 0) = 1 THEN
      DELETE FROM historical_sale_profits WHERE historical_sale_id = ids[1] AND store_id = _store_id;
      st := 'removido'; v_id := ids[1];
    ELSIF v_profit IS NULL THEN st := 'invalida';
    ELSIF coalesce(array_length(ids, 1), 0) = 0 THEN st := 'nao_encontrada';
    ELSIF array_length(ids, 1) > 1 THEN st := 'ambigua';
    ELSE
      v_id := ids[1];
      SELECT total INTO v_total FROM historical_sales WHERE id = v_id;
      IF v_profit > v_total THEN st := 'invalida';
      ELSE
        INSERT INTO historical_sale_profits (historical_sale_id, store_id, profit, source, updated_by, updated_at)
        VALUES (v_id, _store_id, v_profit, _source, auth.uid(), now())
        ON CONFLICT (historical_sale_id) DO UPDATE SET profit = EXCLUDED.profit, source = EXCLUDED.source, updated_by = EXCLUDED.updated_by, updated_at = now();
        st := 'atualizada'; n_ok := n_ok + 1;
      END IF;
    END IF;
    res := res || jsonb_build_array(jsonb_build_object('index', i, 'status', st, 'id', v_id));
  END LOOP;
  INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (_store_id, auth.uid(), 'historical_sale_set_profits', 'historical_sale_profits', NULL);
  RETURN jsonb_build_object('updated', n_ok, 'results', res);
END $$;

-- Resumo do lucro do histórico num período (para o Dashboard e Relatórios). Só para quem vê custos.
CREATE OR REPLACE FUNCTION public.historical_profit_summary(_store_id uuid, _from date, _to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE out jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_store_permission(_store_id, 'view_costs') THEN
    RAISE EXCEPTION 'Sem permissão para ver lucro.'; END IF;
  SELECT jsonb_build_object(
      'sales', count(*),
      'with_profit', count(x.profit),
      'profit', coalesce(sum(x.profit), 0),
      'revenue_with_profit', coalesce(sum(x.total) FILTER (WHERE x.profit IS NOT NULL), 0))
    INTO out
    FROM (SELECT h.total, public.historical_sale_profit(h.id) AS profit
            FROM historical_sales h WHERE h.store_id = _store_id AND h.sold_on BETWEEN _from AND _to) x;
  RETURN out;
END $$;

REVOKE ALL ON FUNCTION public.historical_sale_set_profits(uuid, jsonb, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.historical_profit_summary(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.historical_sale_set_profits(uuid, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.historical_profit_summary(uuid, date, date) TO authenticated;
