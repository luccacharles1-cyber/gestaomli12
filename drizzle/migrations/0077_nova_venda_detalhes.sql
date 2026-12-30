-- Nova venda com os campos do formulário do Mercado Phone: vendedor escolhido, tipo de venda, tipo de entrega, canal e
-- observação interna (nunca entra no recibo). complete_sale não muda: complete_sale_form confere os dados, deixa-os em
-- uma variável da transação e o gatilho abaixo os grava na mesma linha da venda, antes das notificações.
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS sale_type text,
  ADD COLUMN IF NOT EXISTS delivery_type text,
  ADD COLUMN IF NOT EXISTS channel text,
  ADD COLUMN IF NOT EXISTS internal_note text;

CREATE OR REPLACE FUNCTION public.sales_form_details() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE d jsonb := nullif(current_setting('mli.sale_details', true), '')::jsonb;
BEGIN
  IF d IS NULL THEN RETURN NEW; END IF;
  NEW.seller_id := coalesce((d->>'seller_id')::uuid, NEW.seller_id);
  NEW.sale_type := d->>'sale_type';
  NEW.delivery_type := d->>'delivery_type';
  NEW.channel := d->>'channel';
  NEW.internal_note := d->>'internal_note';
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.sales_form_details() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS sales_form_details ON public.sales;
CREATE TRIGGER sales_form_details BEFORE INSERT ON public.sales FOR EACH ROW EXECUTE FUNCTION public.sales_form_details();

CREATE OR REPLACE FUNCTION public.complete_sale_form(
  _store_id uuid, _client_id uuid, _items jsonb, _discount numeric, _payments jsonb, _trade_in jsonb, _notes text,
  _client_token text, _evaluation_id uuid, _details jsonb, _reservation_id uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_seller uuid; v_sale uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF NOT has_store_permission(_store_id, 'register_sales') THEN RAISE EXCEPTION 'Sem permissão para registrar vendas.'; END IF;
  IF nullif(_details->>'seller_id', '') IS NOT NULL THEN
    SELECT user_id INTO v_seller FROM store_members
     WHERE store_id = _store_id AND user_id::text = _details->>'seller_id' AND deactivated_at IS NULL;
    IF v_seller IS NULL THEN RAISE EXCEPTION 'Vendedor não encontrado nesta loja.'; END IF;
  END IF;
  IF _reservation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM device_reservations WHERE id = _reservation_id AND store_id = _store_id) THEN
    RAISE EXCEPTION 'Reserva não encontrada.'; END IF;

  PERFORM set_config('mli.sale_details', jsonb_build_object(
    'seller_id', v_seller,
    'sale_type', nullif(left(btrim(_details->>'sale_type'), 80), ''),
    'delivery_type', nullif(left(btrim(_details->>'delivery_type'), 80), ''),
    'channel', nullif(left(btrim(_details->>'channel'), 80), ''),
    'internal_note', nullif(left(btrim(_details->>'internal_note'), 2000), ''))::text, true);
  IF _reservation_id IS NOT NULL THEN
    v_sale := complete_reservation_sale(_reservation_id, _client_id, _items, _discount, _payments, _trade_in, _notes, _client_token, _evaluation_id);
  ELSE
    v_sale := complete_sale_evaluated(_store_id, _client_id, _items, _discount, _payments, _trade_in, _notes, _client_token, _evaluation_id);
  END IF;
  PERFORM set_config('mli.sale_details', '', true);
  RETURN v_sale;
END $$;
REVOKE ALL ON FUNCTION public.complete_sale_form(uuid, uuid, jsonb, numeric, jsonb, jsonb, text, text, uuid, jsonb, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_sale_form(uuid, uuid, jsonb, numeric, jsonb, jsonb, text, text, uuid, jsonb, uuid) TO authenticated;
