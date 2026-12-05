-- Minhas vendas: o que foi vendido. seller_sales passa a devolver, em cada venda, as linhas com o
-- tipo (aparelho | acessorio), nome, detalhe (cor, condição, bateria), quantidade e preço de venda —
-- para a página mostrar quais aparelhos e acessórios o vendedor vendeu. Continua sem custo, lucro,
-- IMEI ou caixa; mesmas permissões da 0047 (a própria pessoa; a gestão vê qualquer membro).
-- Vendas de uma pessoa no período (datas no fuso da loja, America/Sao_Paulo).
-- _user NULL = o próprio usuário; outra pessoa só para a gestão (manage_team).
CREATE OR REPLACE FUNCTION public.seller_sales(_store uuid, _from date, _to date, _user uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  target uuid := coalesce(_user, auth.uid());
  m record;
  mp text;
  result jsonb;
BEGIN
  IF auth.uid() IS NULL OR my_store_role(_store) IS NULL OR NOT store_access_ok(_store) THEN RAISE EXCEPTION 'Sem acesso a esta loja.'; END IF;
  IF target <> auth.uid() AND NOT has_store_permission(_store, 'manage_team') THEN RAISE EXCEPTION 'Você só pode ver as próprias vendas.'; END IF;
  IF _from IS NULL OR _to IS NULL OR _to < _from OR _to - _from > 400 THEN RAISE EXCEPTION 'Período inválido.'; END IF;
  SELECT user_id, email, mp_seller_name INTO m FROM store_members WHERE store_id = _store AND user_id = target;
  IF NOT FOUND THEN RAISE EXCEPTION 'Membro não encontrado.'; END IF;
  mp := nullif(upper(btrim(m.mp_seller_name)), '');

  WITH g AS (
    SELECT 'gestao'::text AS origin, s.id, (s.created_at AT TIME ZONE 'America/Sao_Paulo')::date AS day, s.created_at AS at,
           s.receipt_number::text AS number, coalesce(c.name, '') AS client, s.total,
           (SELECT count(*) FROM sale_items si WHERE si.sale_id = s.id)
             + coalesce((SELECT sum(pi.quantity) FROM sale_product_items pi WHERE pi.sale_id = s.id), 0) AS items,
           concat_ws(', ',
             (SELECT string_agg(concat_ws(' ', d.model, d.storage), ', ') FROM sale_items si JOIN devices d ON d.id = si.device_id WHERE si.sale_id = s.id),
             (SELECT string_agg(CASE WHEN pi.quantity > 1 THEN pi.quantity || 'x ' ELSE '' END || pi.name, ', ') FROM sale_product_items pi WHERE pi.sale_id = s.id)) AS description,
           coalesce((SELECT jsonb_agg(l ORDER BY l->>'kind' DESC) FROM (
               SELECT jsonb_build_object('kind', 'aparelho', 'name', concat_ws(' ', d.model, d.storage),
                        'detail', concat_ws(' · ', d.color, d.condition::text, CASE WHEN d.battery_health IS NOT NULL THEN 'bateria ' || d.battery_health || '%' END),
                        'qty', 1, 'price', si.price) AS l
                 FROM sale_items si JOIN devices d ON d.id = si.device_id WHERE si.sale_id = s.id
               UNION ALL
               SELECT jsonb_build_object('kind', 'acessorio', 'name', pi.name, 'detail', NULL, 'qty', pi.quantity, 'price', pi.unit_price)
                 FROM sale_product_items pi WHERE pi.sale_id = s.id) x), '[]'::jsonb) AS lines
      FROM sales s LEFT JOIN clients c ON c.id = s.client_id
     WHERE s.store_id = _store AND s.seller_id = target AND s.status = 'concluida'
       AND (s.created_at AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN _from AND _to
  ), h AS (
    SELECT 'mercado_phone'::text, hs.id, hs.sold_on, hs.sold_on::timestamptz, hs.source_sale_id,
           coalesce(c.name, hs.client_name, ''), hs.total,
           coalesce((SELECT sum(coalesce(i.quantity, 1)) FROM historical_sale_items i WHERE i.historical_sale_id = hs.id), 0),
           (SELECT string_agg(CASE WHEN coalesce(i.quantity, 1) > 1 THEN i.quantity || 'x ' ELSE '' END || i.description, ', ' ORDER BY i.position)
              FROM historical_sale_items i WHERE i.historical_sale_id = hs.id),
           coalesce((SELECT jsonb_agg(jsonb_build_object(
                       'kind', CASE WHEN i.kind = 'aparelho' THEN 'aparelho' ELSE 'acessorio' END,
                       'name', CASE WHEN d.id IS NOT NULL THEN concat_ws(' ', d.model, d.storage) ELSE i.description END,
                       'detail', nullif(concat_ws(' · ', d.color, coalesce(i.condition, d.condition::text),
                                   CASE WHEN coalesce(i.battery_health, d.battery_health) IS NOT NULL THEN 'bateria ' || coalesce(i.battery_health, d.battery_health) || '%' END), ''),
                       'qty', coalesce(i.quantity, 1), 'price', i.unit_price) ORDER BY i.position)
              FROM historical_sale_items i LEFT JOIN devices d ON d.id = i.device_id AND d.store_id = hs.store_id
             WHERE i.historical_sale_id = hs.id), '[]'::jsonb)
      FROM historical_sales hs LEFT JOIN clients c ON c.id = hs.client_id
     WHERE mp IS NOT NULL AND hs.store_id = _store AND upper(btrim(hs.seller_name)) = mp
       AND hs.sold_on BETWEEN _from AND _to
  ), allv AS (SELECT * FROM g UNION ALL SELECT * FROM h)
  SELECT jsonb_build_object(
    'email', m.email,
    'mp_seller_name', mp,
    'count', (SELECT count(*) FROM allv),
    'revenue', coalesce((SELECT sum(total) FROM allv), 0),
    'items', coalesce((SELECT sum(items) FROM allv), 0),
    'by_day', coalesce((SELECT jsonb_agg(jsonb_build_object('day', day, 'count', n, 'revenue', r) ORDER BY day)
                          FROM (SELECT day, count(*) n, sum(total) r FROM allv GROUP BY day) d), '[]'::jsonb),
    'sales', coalesce((SELECT jsonb_agg(jsonb_build_object('origin', origin, 'id', id, 'day', day, 'number', number,
                          'client', client, 'total', total, 'items', items, 'description', description, 'lines', lines) ORDER BY at DESC, number DESC)
                          FROM (SELECT * FROM allv ORDER BY at DESC LIMIT 500) x), '[]'::jsonb),
    'leads_claimed', (SELECT count(*) FROM conversation_assignments a WHERE a.store_id = _store AND a.to_user = target
                        AND a.action IN ('assumiu', 'redistribuiu') AND (a.created_at AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN _from AND _to),
    'deals_won', (SELECT count(*) FROM opportunities o WHERE o.store_id = _store AND o.owner_id = target AND o.stage = 'concluida'
                        AND (o.updated_at AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN _from AND _to)
  ) INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.seller_sales(uuid, date, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seller_sales(uuid, date, date, uuid) TO authenticated;
