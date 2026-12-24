-- Mercado Phone → Gestão MLI automático (histórico), sem depender da Netlify nem do Chrome.
-- A Edge Function `mercado-phone-sync` (Supabase) lê as vendas novas pela API do Mercado Phone a cada 3 minutos
-- (pg_cron + pg_net) e grava cada uma por `mp_auto_import_sale`, que faz o mesmo caminho da rotina manual:
-- sale_history_preview → (cliente novo se nenhum bate pelo telefone) → sale_history_import → historical_sale_apply_stock.
-- Nunca cria venda do PDV, recebimento, caixa ou contas a receber. Idempotente por source_sale_id e pelo
-- client_token `mp-api-<id>`; preview com IMEI já vendido no Gestão ou venda duplicada não grava nada.

CREATE EXTENSION IF NOT EXISTS pg_net;
CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE OR REPLACE FUNCTION public.mp_auto_import_sale(_store_id uuid, _remote_id bigint, _sale jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _owner uuid;
  _prev jsonb;
  _p jsonb;
  _sale2 jsonb := _sale;
  _res jsonb;
  _id uuid;
  _status text;
  _stock jsonb;
  _phone text := nullif(btrim(_sale->>'client_phone'), '');
  _name text := nullif(btrim(_sale->>'client_name'), '');
  _token text := 'mp-api-' || _remote_id;
BEGIN
  IF EXISTS (SELECT 1 FROM historical_sales WHERE store_id = _store_id AND source_sale_id = _remote_id::text) THEN
    RETURN jsonb_build_object('status', 'existente');
  END IF;

  SELECT user_id INTO _owner FROM store_members
   WHERE store_id = _store_id AND role = 'owner' ORDER BY created_at LIMIT 1;
  IF _owner IS NULL THEN RAISE EXCEPTION 'Loja sem dono.'; END IF;
  -- As funções do histórico conferem permissão por auth.uid(): grava em nome do dono, só nesta transação.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _owner, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', _owner::text, true);

  _prev := sale_history_preview(_store_id, jsonb_build_array(_sale));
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

  -- Cliente: liga pelo telefone; se nenhum cliente da loja bate, cria (origem Mercado Phone), como na rotina manual.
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
      'name', 'Mercado Phone (automático) ' || _remote_id,
      'kind', 'pdf',
      'sha256', encode(extensions.digest(_token, 'sha256'), 'hex'),
      'sales_in_file', 1,
      'sheet_total', ((SELECT coalesce(sum((i->>'unit_price')::numeric * coalesce((i->>'quantity')::int, 1)), 0)
                         FROM jsonb_array_elements(_sale->'items') i) - coalesce(nullif(_sale->>'discount', '')::numeric, 0))::text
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
$$;

REVOKE ALL ON FUNCTION public.mp_auto_import_sale(uuid, bigint, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mp_auto_import_sale(uuid, bigint, jsonb) TO service_role;

-- Agenda: a cada 3 minutos chama a Edge Function. Ela mesma respeita mercado_phone_import_claim (≥ 2 min por loja),
-- então chamadas extras não fazem rodadas a mais.
SELECT cron.unschedule('mercado-phone-sync') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mercado-phone-sync');
SELECT cron.schedule(
  'mercado-phone-sync',
  '*/3 * * * *',
  $cron$SELECT net.http_post(
    url := 'https://wcciiybzpaajrxilgiuj.supabase.co/functions/v1/mercado-phone-sync',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )$cron$
);
