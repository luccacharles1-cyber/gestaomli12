-- Minhas vendas (dashboard do vendedor).
-- As vendas da loja vêm de duas fontes: o PDV do Gestão (sales.seller_id = quem vendeu) e o histórico
-- importado do Mercado Phone (historical_sales.seller_name, texto como "SAMUEL"). Cada membro pode ser
-- ligado ao seu nome no Mercado Phone (store_members.mp_seller_name), definido pela gestão.
-- seller_sales devolve SÓ as vendas da própria pessoa (a gestão pode consultar qualquer membro):
-- quantidade, faturamento, ticket, por dia e a lista de vendas — nunca custo, lucro, margem ou caixa.

ALTER TABLE public.store_members ADD COLUMN IF NOT EXISTS mp_seller_name text;
CREATE UNIQUE INDEX IF NOT EXISTS store_members_mp_seller_name
  ON public.store_members (store_id, upper(btrim(mp_seller_name))) WHERE mp_seller_name IS NOT NULL;

-- Nomes de vendedor que aparecem no histórico do Mercado Phone (para escolher na Equipe).
CREATE OR REPLACE FUNCTION public.mp_seller_names(_store uuid)
RETURNS TABLE (name text, sales bigint, last_sale date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
#variable_conflict use_column
BEGIN
  IF NOT has_store_permission(_store, 'manage_team') THEN RAISE EXCEPTION 'Sem permissão para gerenciar a equipe.'; END IF;
  RETURN QUERY
  SELECT upper(btrim(h.seller_name)), count(*), max(h.sold_on)
    FROM historical_sales h
   WHERE h.store_id = _store AND nullif(btrim(h.seller_name), '') IS NOT NULL
   GROUP BY 1 ORDER BY 2 DESC;
END $$;
REVOKE ALL ON FUNCTION public.mp_seller_names(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mp_seller_names(uuid) TO authenticated;

-- Liga (ou desliga, com NULL) um membro ao nome dele no Mercado Phone. Gestão de equipe; registrado.
CREATE OR REPLACE FUNCTION public.set_member_mp_seller(_member_id uuid, _name text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE m record; n text := nullif(upper(btrim(coalesce(_name, ''))), '');
BEGIN
  SELECT * INTO m FROM store_members WHERE id = _member_id FOR UPDATE;
  IF NOT FOUND OR NOT has_store_permission(m.store_id, 'manage_team') THEN RAISE EXCEPTION 'Sem permissão para gerenciar a equipe.'; END IF;
  IF n IS NOT NULL AND EXISTS (SELECT 1 FROM store_members WHERE store_id = m.store_id AND id <> m.id AND upper(btrim(mp_seller_name)) = n) THEN
    RAISE EXCEPTION 'O nome % do Mercado Phone já está ligado a outro membro.', n;
  END IF;
  UPDATE store_members SET mp_seller_name = n WHERE id = _member_id;
  INSERT INTO audit_log (store_id, actor, action, entity, entity_id)
  VALUES (m.store_id, auth.uid(), 'member_mp_seller_set', 'store_members', m.id);
END $$;
REVOKE ALL ON FUNCTION public.set_member_mp_seller(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_member_mp_seller(uuid, text) TO authenticated;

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
             (SELECT string_agg(CASE WHEN pi.quantity > 1 THEN pi.quantity || 'x ' ELSE '' END || pi.name, ', ') FROM sale_product_items pi WHERE pi.sale_id = s.id)) AS description
      FROM sales s LEFT JOIN clients c ON c.id = s.client_id
     WHERE s.store_id = _store AND s.seller_id = target AND s.status = 'concluida'
       AND (s.created_at AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN _from AND _to
  ), h AS (
    SELECT 'mercado_phone'::text, hs.id, hs.sold_on, hs.sold_on::timestamptz, hs.source_sale_id,
           coalesce(c.name, hs.client_name, ''), hs.total,
           coalesce((SELECT sum(coalesce(i.quantity, 1)) FROM historical_sale_items i WHERE i.historical_sale_id = hs.id), 0),
           (SELECT string_agg(CASE WHEN coalesce(i.quantity, 1) > 1 THEN i.quantity || 'x ' ELSE '' END || i.description, ', ' ORDER BY i.position)
              FROM historical_sale_items i WHERE i.historical_sale_id = hs.id)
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
                          'client', client, 'total', total, 'items', items, 'description', description) ORDER BY at DESC, number DESC)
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
