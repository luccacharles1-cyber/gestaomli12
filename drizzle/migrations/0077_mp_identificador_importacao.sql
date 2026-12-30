-- Mercado Phone automático: o identificador da importação ficava curto demais.
-- sale_history_import exige client_token com 16 a 100 caracteres; 'mp-api-' + número da venda com 8 dígitos
-- (ex.: mp-api-10473399) tem 15, então toda venda atual era recusada com "Identificador da importação inválido."
-- Correção: o número vai com zeros à esquerda (10 dígitos) — mp-api-0010473399 — mantendo o prefixo 'mp-api-',
-- que a notificação de venda (0071, notify_mp_sale: client_token LIKE 'mp-api-%') usa para reconhecer a origem.
-- O corpo abaixo é o que está em produção (inclui a versão da venda editada, `_sale->>'version'`, aplicada antes
-- sem arquivo no repositório); só a linha do _token muda. Nenhuma venda já importada usa este identificador.
CREATE OR REPLACE FUNCTION public.mp_auto_import_sale(_store_id uuid, _remote_id bigint, _sale jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _owner uuid;
  _prev jsonb;
  _p jsonb;
  _sale2 jsonb := _sale - 'version';
  _res jsonb;
  _id uuid;
  _status text;
  _stock jsonb;
  _phone text := nullif(btrim(_sale->>'client_phone'), '');
  _name text := nullif(btrim(_sale->>'client_name'), '');
  _version text := nullif(regexp_replace(coalesce(_sale->>'version', ''), '[^a-z0-9]', '', 'g'), '');
  _token text := 'mp-api-' || lpad(_remote_id::text, 10, '0') || coalesce('-' || _version, '');
BEGIN
  IF EXISTS (SELECT 1 FROM historical_sales WHERE store_id = _store_id AND source_sale_id = _remote_id::text) THEN
    RETURN jsonb_build_object('status', 'existente');
  END IF;

  SELECT user_id INTO _owner FROM store_members
   WHERE store_id = _store_id AND role = 'owner' ORDER BY created_at LIMIT 1;
  IF _owner IS NULL THEN RAISE EXCEPTION 'Loja sem dono.'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _owner, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', _owner::text, true);

  _prev := sale_history_preview(_store_id, jsonb_build_array(_sale2));
  _p := _prev->0;
  IF coalesce((_p->>'duplicate')::boolean, false) THEN
    RETURN jsonb_build_object('status', 'duplicada', 'motivo', 'Venda igual já está no histórico.');
  END IF;
  IF jsonb_array_length(coalesce(_p->'imeis_sold_in_gestao', '[]')) > 0 THEN
    RETURN jsonb_build_object('status', 'revisar', 'motivo', 'IMEI já vendido no Gestão MLI.');
  END IF;
  IF jsonb_array_length(coalesce(_p->'imeis_in_history', '[]')) > 0 THEN
    RETURN jsonb_build_object('status', 'revisar', 'motivo', 'IMEI já está em outra venda do histórico.');
  END IF;

  IF coalesce((_p->>'client_matches')::int, 0) = 0 AND _name IS NOT NULL AND _phone IS NOT NULL
     AND length(regexp_replace(_phone, '\D', '', 'g')) >= 10 THEN
    INSERT INTO clients (store_id, name, whatsapp, origin, created_by)
    VALUES (_store_id, _name, _phone, 'Mercado Phone', _owner);
  END IF;

  IF jsonb_array_length(coalesce(_p->'imeis_in_stock', '[]')) > 0 THEN
    _sale2 := jsonb_set(_sale2, '{review_note}', to_jsonb('Aparelho vendido no Mercado Phone, baixa do estoque'::text));
  END IF;

  _res := sale_history_import(
    _store_id,
    jsonb_build_object(
      'name', 'Mercado Phone (automático) ' || _remote_id || coalesce(' v' || _version, ''),
      'kind', 'pdf',
      'sha256', encode(extensions.digest(_token, 'sha256'), 'hex'),
      'sales_in_file', 1,
      'sheet_total', ((SELECT coalesce(sum((i->>'unit_price')::numeric * coalesce((i->>'quantity')::int, 1)), 0)
                         FROM jsonb_array_elements(_sale2->'items') i) - coalesce(nullif(_sale2->>'discount', '')::numeric, 0))::text
    ),
    jsonb_build_array(_sale2),
    _token
  );
  _status := _res->'results'->0->>'status';
  _id := nullif(_res->'results'->0->>'id', '')::uuid;
  IF _status = 'importada' AND _id IS NOT NULL THEN
    _stock := historical_sale_apply_stock(_id);
  END IF;
  RETURN jsonb_build_object('status', coalesce(_status, 'erro'), 'id', _id, 'estoque', _stock);
END;
$function$;
REVOKE ALL ON FUNCTION public.mp_auto_import_sale(uuid, bigint, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mp_auto_import_sale(uuid, bigint, jsonb) TO service_role;

-- Liberação própria da sincronização do Supabase (Edge Function mercado-phone-sync), na coluna sync_run_at.
-- O caminho antigo pela Netlify (importação como venda do PDV, que criou vendas por engano em 28–29/12) usa
-- mercado_phone_import_claim, que segue DESLIGADO: em produção ele já respondia sempre false, sem arquivo no
-- repositório; aqui fica registrado. Assim só o histórico volta a receber as vendas do Mercado Phone.
CREATE OR REPLACE FUNCTION public.mercado_phone_import_claim(_store_id uuid, _min_interval interval)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT false
$$;
REVOKE ALL ON FUNCTION public.mercado_phone_import_claim(uuid, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mercado_phone_import_claim(uuid, interval) TO service_role;

CREATE OR REPLACE FUNCTION public.mercado_phone_sync_claim(_store_id uuid, _min_interval interval)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH u AS (
    UPDATE mercado_phone_import_state SET sync_run_at = now()
     WHERE store_id = _store_id AND (sync_run_at IS NULL OR sync_run_at < now() - _min_interval)
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u)
$$;
REVOKE ALL ON FUNCTION public.mercado_phone_sync_claim(uuid, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mercado_phone_sync_claim(uuid, interval) TO service_role;
