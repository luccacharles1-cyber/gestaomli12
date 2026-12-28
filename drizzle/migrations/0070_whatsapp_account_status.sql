-- Estado da conexão do WhatsApp (eventos account_update da Meta + verificação no servidor).
--
-- Antes: o evento account_update gravava "Meta: <evento>" em last_error de TODAS as conexões (o UPDATE não filtrava
-- pela conta) e ignorava ACCOUNT_RECONNECTED. Assim o ACCOUNT_OFFBOARDED de 30/11 (seguido 22 s depois de
-- ACCOUNT_RECONNECTED, da mesma conta) ficou para sempre na DeLucca e também apareceu na conexão de outra loja.
--
-- Agora são três informações distintas:
--   last_event / last_event_at / last_event_received_at / last_event_details  → o último evento da Meta para a conta;
--   status                                                                      → o estado operacional;
--   validated_at / validation / last_error                                     → a última verificação feita no servidor.
-- status: conectado (validado; envios liberados) | revalidar (reconectado ou reativado: precisa verificar antes de
-- enviar) | desconectado | sem_permissao | token_invalido | restrito | conta_excluida. Só 'conectado' envia.
-- Um evento só afeta conexões cuja conta (details.business_account_id) é a do evento e, se o evento citar um número,
-- só esse número. Evento mais antigo que o último já aplicado, ou anterior à última verificação bem-sucedida, não muda
-- o status (duplicados e atrasados não desfazem uma reconexão validada).

ALTER TABLE public.whatsapp_connections
  ADD COLUMN IF NOT EXISTS last_event text,
  ADD COLUMN IF NOT EXISTS last_event_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_event_received_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_event_details jsonb,
  ADD COLUMN IF NOT EXISTS validated_at timestamptz,
  ADD COLUMN IF NOT EXISTS validation jsonb;

ALTER TABLE public.whatsapp_connections DROP CONSTRAINT IF EXISTS whatsapp_connections_status_check;
ALTER TABLE public.whatsapp_connections ADD CONSTRAINT whatsapp_connections_status_check
  CHECK (status IN ('conectado', 'revalidar', 'desconectado', 'sem_permissao', 'token_invalido', 'restrito', 'conta_excluida'));

-- Estado que cada evento impõe (NULL = só registra o evento, sem mudar o status).
CREATE OR REPLACE FUNCTION public.wa_account_event_status(_event text, _value jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE _event
    WHEN 'ACCOUNT_OFFBOARDED' THEN 'desconectado'
    WHEN 'ACCOUNT_RECONNECTED' THEN 'revalidar'
    WHEN 'PARTNER_REMOVED' THEN 'sem_permissao'
    WHEN 'PARTNER_APP_UNINSTALLED' THEN 'sem_permissao'
    WHEN 'ACCOUNT_RESTRICTION' THEN 'restrito'
    WHEN 'ACCOUNT_DELETED' THEN 'conta_excluida'
    WHEN 'DISABLED_UPDATE' THEN CASE _value->'ban_info'->>'waba_ban_state'
      WHEN 'DISABLE' THEN 'restrito' WHEN 'REINSTATE' THEN 'revalidar' ELSE NULL END
    ELSE NULL END
$$;

-- Eventos que interessam à conexão (os demais — preço, chamadas, configuração do webhook — são ignorados aqui).
CREATE OR REPLACE FUNCTION public.wa_account_event_relevant(_event text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT _event IN ('ACCOUNT_OFFBOARDED', 'ACCOUNT_RECONNECTED', 'PARTNER_REMOVED', 'PARTNER_APP_UNINSTALLED',
    'PARTNER_ADDED', 'PARTNER_APP_INSTALLED', 'ACCOUNT_RESTRICTION', 'ACCOUNT_DELETED', 'ACCOUNT_VIOLATION', 'DISABLED_UPDATE')
$$;

/** Aplica um account_update guardado. Devolve quantas conexões mudaram. Só service_role. */
CREATE OR REPLACE FUNCTION public.wa_apply_account_update(_payload jsonb, _received_at timestamptz) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v jsonb := _payload->'entry'->0->'changes'->0->'value';
  evt text := v->>'event';
  waba text := coalesce(nullif(v->'waba_info'->>'waba_id', ''), nullif(_payload->'entry'->0->>'id', ''));
  phone text := regexp_replace(coalesce(v->>'phone_number', ''), '\D', '', 'g');
  t text := _payload->'entry'->0->>'time';
  ev_at timestamptz;
  new_status text;
  n int;
BEGIN
  IF evt IS NULL OR waba IS NULL OR NOT wa_account_event_relevant(evt) THEN RETURN 0; END IF;
  -- Hora do evento: entry.time (Unix, segundos) da Meta; senão event_time; senão a chegada.
  IF t ~ '^\d{9,11}$' THEN ev_at := to_timestamp(t::bigint);
  ELSIF v->>'event_time' IS NOT NULL THEN
    BEGIN ev_at := (v->>'event_time')::timestamptz; EXCEPTION WHEN others THEN ev_at := NULL; END;
  END IF;
  ev_at := coalesce(ev_at, _received_at);
  new_status := wa_account_event_status(evt, v);
  UPDATE whatsapp_connections c SET
      last_event = evt,
      last_event_at = ev_at,
      last_event_received_at = _received_at,
      last_event_details = nullif(jsonb_strip_nulls(jsonb_build_object(
        'ban_info', v->'ban_info', 'restriction_info', v->'restriction_info', 'violation_info', v->'violation_info',
        'disconnection_info', v->'disconnection_info', 'phone_number', v->'phone_number')), '{}'::jsonb),
      status = CASE WHEN new_status IS NOT NULL AND (c.validated_at IS NULL OR ev_at > c.validated_at)
                    THEN new_status ELSE c.status END
    WHERE c.details->>'business_account_id' = waba
      AND (phone = '' OR regexp_replace(coalesce(c.display_phone, ''), '\D', '', 'g') = phone)
      AND (c.last_event_at IS NULL OR (ev_at, _received_at) >= (c.last_event_at, c.last_event_received_at));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.wa_apply_account_update(jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wa_apply_account_update(jsonb, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.wa_account_event_status(text, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.wa_account_event_relevant(text) FROM PUBLIC, anon;

/**
 * Resultado da verificação feita no servidor (server fn, depois de conferir o dono). 'conectado' só vale se nenhum
 * evento da Meta chegou depois do início da verificação; nesse caso devolve 'evento_novo' e nada muda.
 */
CREATE OR REPLACE FUNCTION public.wa_connection_set_validation(_store uuid, _status text, _started timestamptz, _result jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c record;
BEGIN
  IF _status NOT IN ('conectado', 'revalidar', 'desconectado', 'sem_permissao', 'token_invalido', 'restrito', 'conta_excluida') THEN
    RAISE EXCEPTION 'Estado inválido.';
  END IF;
  SELECT * INTO c FROM whatsapp_connections WHERE store_id = _store FOR UPDATE;
  IF NOT FOUND THEN RETURN 'sem_conexao'; END IF;
  IF _status = 'conectado' AND c.last_event_received_at IS NOT NULL AND c.last_event_received_at >= _started THEN
    UPDATE whatsapp_connections SET validation = _result || jsonb_build_object('at', now(), 'outcome', 'evento_novo'), checked_at = now()
      WHERE id = c.id;
    RETURN 'evento_novo';
  END IF;
  UPDATE whatsapp_connections SET
      status = _status,
      validated_at = CASE WHEN _status = 'conectado' THEN _started ELSE validated_at END,
      validation = _result || jsonb_build_object('at', now(), 'outcome', _status),
      last_error = CASE WHEN _status = 'conectado' THEN NULL ELSE left(coalesce(_result->>'message', _status), 500) END,
      checked_at = now()
    WHERE id = c.id;
  RETURN _status;
END $$;
REVOKE ALL ON FUNCTION public.wa_connection_set_validation(uuid, text, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wa_connection_set_validation(uuid, text, timestamptz, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.wa_process_event(_delivery_id text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE ev record; v jsonb; st uuid; pnid text; msg jsonb; stat jsonb;
BEGIN
  SELECT * INTO ev FROM whatsapp_webhook_events WHERE delivery_id = _delivery_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  IF ev.processed_at IS NOT NULL THEN RETURN 'done'; END IF;
  v := ev.payload->'entry'->0->'changes'->0->'value';
  pnid := v->'metadata'->>'phone_number_id';
  -- 'whatsapp.message_echo' (webhook direto da Meta) e 'whatsapp.smb_message_echoes' (gateway do Lovable)
  IF ev.event IN ('whatsapp.message', 'whatsapp.message_echo', 'whatsapp.smb_message_echoes') THEN
    SELECT store_id INTO st FROM whatsapp_connections WHERE phone_number_id = pnid;
    IF st IS NULL THEN
      UPDATE whatsapp_webhook_events SET attempts = attempts + 1, processing_error = 'Número não vinculado a nenhuma loja' WHERE id = ev.id;
      RETURN 'unlinked';
    END IF;
    IF ev.event = 'whatsapp.message' THEN
      FOR msg IN SELECT * FROM jsonb_array_elements(coalesce(v->'messages', '[]'::jsonb)) LOOP
        PERFORM wa_store_message(st, pnid, 'in', msg, v);
      END LOOP;
    ELSE
      FOR msg IN SELECT * FROM jsonb_array_elements(coalesce(v->'message_echoes', '[]'::jsonb)) LOOP
        PERFORM wa_store_message(st, pnid, 'out', msg, v);
      END LOOP;
    END IF;
  ELSIF ev.event = 'whatsapp.status' THEN
    FOR stat IN SELECT * FROM jsonb_array_elements(coalesce(v->'statuses', '[]'::jsonb)) LOOP
      INSERT INTO whatsapp_status_events (wa_message_id, status, provider_at, errors, delivery_id)
        VALUES (stat->>'id', stat->>'status', to_timestamp((stat->>'timestamp')::bigint), stat->'errors', _delivery_id)
        ON CONFLICT DO NOTHING;
      PERFORM wa_apply_statuses(stat->>'id');
    END LOOP;
  ELSIF ev.event = 'whatsapp.account_update' THEN
    PERFORM wa_apply_account_update(ev.payload, ev.received_at);
  END IF;
  UPDATE whatsapp_webhook_events SET processed_at = now(), processing_error = NULL, attempts = attempts + 1 WHERE id = ev.id;
  RETURN 'processed';
END $$;
REVOKE ALL ON FUNCTION public.wa_process_event(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wa_process_event(text) TO service_role;

-- Dados existentes: o texto "Meta: <evento>" gravado pela versão antiga sai de last_error (era copiado para todas as
-- lojas) e os account_update guardados são reaplicados, em ordem de chegada, com a regra nova (por conta).
UPDATE public.whatsapp_connections SET last_error = NULL WHERE last_error LIKE 'Meta: %';
DO $$
DECLARE e record;
BEGIN
  FOR e IN SELECT payload, received_at FROM public.whatsapp_webhook_events
            WHERE event = 'whatsapp.account_update' ORDER BY received_at, id LOOP
    PERFORM public.wa_apply_account_update(e.payload, e.received_at);
  END LOOP;
END $$;
