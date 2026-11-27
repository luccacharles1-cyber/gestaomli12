-- WhatsApp ⇄ CRM: mensagens enviadas fora do CRM (celular/WhatsApp Web), edições, exclusões,
-- vínculo automático com o cliente e número conectado em cada mensagem.

ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS phone_number_id text;
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS edited_at timestamptz;
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS revoked_at timestamptz;
CREATE INDEX IF NOT EXISTS conversations_client ON public.conversations (store_id, client_id);

-- Chave de comparação de telefones: a Meta entrega números brasileiros de celular sem o nono
-- dígito (55 + DDD + 8), enquanto o CRM costuma guardar com ele. Ambos viram 55 + DDD + 8 dígitos.
CREATE OR REPLACE FUNCTION public.wa_phone_key(_phone text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  WITH d AS (SELECT regexp_replace(coalesce(_phone,''), '\D', '', 'g') AS v),
       e AS (SELECT CASE WHEN length(v) < 10 THEN NULL WHEN length(v) <= 11 THEN '55' || v ELSE v END AS v FROM d)
  SELECT CASE WHEN v LIKE '55%' AND length(v) IN (12, 13) THEN '55' || substr(v, 3, 2) || right(v, 8) ELSE v END FROM e
$$;

-- Vincula a conversa ao cliente da MESMA loja quando há exatamente um cadastro com esse WhatsApp.
-- Com dois ou mais cadastros, nada é feito: a tela de Atendimento pede para escolher.
CREATE OR REPLACE FUNCTION public.wa_link_client(_conv uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c record; v_client uuid; n int;
BEGIN
  SELECT id, store_id, phone, client_id INTO c FROM conversations WHERE id = _conv;
  IF NOT FOUND OR c.client_id IS NOT NULL THEN RETURN c.client_id; END IF;
  SELECT count(*), min(id::text)::uuid INTO n, v_client FROM clients
   WHERE store_id = c.store_id AND whatsapp IS NOT NULL AND wa_phone_key(whatsapp) = wa_phone_key(c.phone);
  IF n = 1 THEN UPDATE conversations SET client_id = v_client WHERE id = _conv; RETURN v_client; END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.wa_link_client(uuid) FROM PUBLIC, anon, authenticated;

-- Conversa da loja para um telefone, comparando pela chave (evita duplicar a mesma pessoa).
CREATE OR REPLACE FUNCTION public.wa_conversation_for(_store uuid, _phone text, _name text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE conv uuid;
BEGIN
  SELECT id INTO conv FROM conversations WHERE store_id = _store AND channel = 'whatsapp' AND wa_phone_key(phone) = wa_phone_key(_phone)
   ORDER BY (phone = _phone) DESC, created_at LIMIT 1;
  IF conv IS NULL THEN
    INSERT INTO conversations (store_id, phone, contact_name) VALUES (_store, _phone, _name)
      ON CONFLICT (store_id, channel, phone) DO UPDATE SET contact_name = coalesce(conversations.contact_name, EXCLUDED.contact_name)
      RETURNING id INTO conv;
  ELSIF _name IS NOT NULL THEN
    UPDATE conversations SET contact_name = coalesce(contact_name, _name) WHERE id = conv AND contact_name IS NULL;
  END IF;
  PERFORM wa_link_client(conv);
  RETURN conv;
END $$;
REVOKE ALL ON FUNCTION public.wa_conversation_for(uuid, text, text) FROM PUBLIC, anon, authenticated;

-- Grava uma mensagem (recebida ou enviada fora do CRM), tratando edição e exclusão.
-- Idempotente pelo wa_message_id: reenvios do provedor e mensagens já salvas pelo CRM não duplicam.
-- Edição/exclusão que chega antes da original cria a linha com o id original; quando a original
-- chegar, o ON CONFLICT mantém a versão editada/apagada.
CREATE OR REPLACE FUNCTION public.wa_store_message(_store uuid, _pnid text, _dir text, _msg jsonb, _value jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE ph text; nm text; ts timestamptz; mtype text; content jsonb; media jsonb; v_body text; conv uuid; ins uuid; target text; kind text;
BEGIN
  ph := regexp_replace(coalesce(CASE WHEN _dir = 'in' THEN _msg->>'from' ELSE _msg->>'to' END, ''), '\D', '', 'g');
  IF ph = '' THEN RETURN NULL; END IF;
  SELECT c->'profile'->>'name' INTO nm FROM jsonb_array_elements(coalesce(_value->'contacts','[]'::jsonb)) c
   WHERE wa_phone_key(c->>'wa_id') = wa_phone_key(ph) LIMIT 1;
  ts := to_timestamp((_msg->>'timestamp')::bigint);
  kind := _msg->>'type';
  content := CASE WHEN kind = 'edit' THEN _msg->'edit'->'message' ELSE _msg END;
  target := CASE WHEN kind = 'edit' THEN _msg->'edit'->>'original_message_id'
                 WHEN kind = 'revoke' THEN _msg->'revoke'->>'original_message_id' ELSE _msg->>'id' END;
  mtype := coalesce(content->>'type', kind);
  media := CASE WHEN mtype IN ('image','document','audio','video','sticker') THEN content->mtype END;
  v_body := CASE WHEN mtype = 'text' THEN content->'text'->>'body'
               WHEN media IS NOT NULL THEN coalesce(media->>'caption', media->>'filename')
               WHEN mtype = 'button' THEN content->'button'->>'text'
               WHEN mtype = 'interactive' THEN coalesce(content->'interactive'->'button_reply'->>'title', content->'interactive'->'list_reply'->>'title')
               WHEN mtype = 'reaction' THEN content->'reaction'->>'emoji'
               WHEN mtype = 'location' THEN coalesce(content->'location'->>'name', content->'location'->>'address', 'Localização') END;
  conv := wa_conversation_for(_store, ph, nm);

  IF kind = 'edit' THEN
    UPDATE messages m SET body = coalesce(v_body, m.body), edited_at = greatest(coalesce(m.edited_at, ts), ts)
      WHERE m.wa_message_id = target AND m.store_id = _store RETURNING m.id INTO ins;
    IF ins IS NOT NULL THEN RETURN ins; END IF;
  ELSIF kind = 'revoke' THEN
    UPDATE messages m SET revoked_at = coalesce(m.revoked_at, ts) WHERE m.wa_message_id = target AND m.store_id = _store RETURNING m.id INTO ins;
    IF ins IS NOT NULL THEN RETURN ins; END IF;
    mtype := 'text'; v_body := NULL;
  END IF;

  INSERT INTO messages (store_id, conversation_id, direction, wa_message_id, phone_number_id, type, body, media_id, media_mime, status,
                        sent_at, provider_at, created_at, edited_at, revoked_at)
    VALUES (_store, conv, _dir, target, _pnid, mtype, v_body, media->>'id', media->>'mime_type',
            CASE WHEN _dir = 'in' THEN 'received' ELSE 'sent' END,
            CASE WHEN _dir = 'out' THEN ts END, ts, ts,
            CASE WHEN kind = 'edit' THEN ts END, CASE WHEN kind = 'revoke' THEN ts END)
    ON CONFLICT (wa_message_id) DO NOTHING RETURNING id INTO ins;
  IF ins IS NULL OR kind IN ('edit','revoke') THEN RETURN ins; END IF;

  IF _dir = 'in' THEN
    UPDATE conversations SET unread_count = unread_count + 1,
      last_inbound_at = greatest(coalesce(last_inbound_at, ts), ts),
      last_message_at = greatest(coalesce(last_message_at, ts), ts),
      last_message_preview = CASE WHEN last_message_at IS NULL OR ts >= last_message_at THEN left(coalesce(v_body, '['||mtype||']'), 120) ELSE last_message_preview END
    WHERE id = conv;
  ELSE
    -- Enviada fora do CRM: não abre a janela de 24 h nem soma não lidas.
    UPDATE conversations SET
      last_message_at = greatest(coalesce(last_message_at, ts), ts),
      last_message_preview = CASE WHEN last_message_at IS NULL OR ts >= last_message_at THEN left(coalesce(v_body, '['||mtype||']'), 120) ELSE last_message_preview END
    WHERE id = conv;
    PERFORM wa_apply_statuses(target);
  END IF;
  RETURN ins;
END $$;
REVOKE ALL ON FUNCTION public.wa_store_message(uuid, text, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.wa_process_event(_delivery_id text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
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
    UPDATE whatsapp_connections SET last_error = 'Meta: ' || coalesce(v->>'event', 'atualização da conta'), checked_at = now()
      WHERE v->>'event' IN ('PARTNER_REMOVED', 'PARTNER_APP_UNINSTALLED', 'DISABLED_UPDATE', 'ACCOUNT_OFFBOARDED');
  END IF;
  UPDATE whatsapp_webhook_events SET processed_at = now(), processing_error = NULL, attempts = attempts + 1 WHERE id = ev.id;
  RETURN 'processed';
END $$;
REVOKE ALL ON FUNCTION public.wa_process_event(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wa_process_event(text) TO service_role;

-- Reprocessa, em ordem, eventos já guardados que a versão anterior ignorava (ecos do celular,
-- edições, exclusões). Idempotente: o que já está salvo não duplica. Uso: na virada, após importar.
CREATE OR REPLACE FUNCTION public.wa_replay_events() RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e record; n int := 0;
BEGIN
  UPDATE whatsapp_webhook_events SET processed_at = NULL
   WHERE event IN ('whatsapp.message', 'whatsapp.message_echo', 'whatsapp.smb_message_echoes');
  FOR e IN SELECT delivery_id FROM whatsapp_webhook_events WHERE processed_at IS NULL
           ORDER BY coalesce((payload->'entry'->0->'changes'->0->'value'->'messages'->0->>'timestamp')::bigint,
                             (payload->'entry'->0->'changes'->0->'value'->'message_echoes'->0->>'timestamp')::bigint, 0), received_at LOOP
    PERFORM wa_process_event(e.delivery_id); n := n + 1;
  END LOOP;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.wa_replay_events() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wa_replay_events() TO service_role;

-- Vincula as conversas existentes que têm exatamente um cliente com o mesmo WhatsApp.
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT id FROM public.conversations WHERE client_id IS NULL LOOP PERFORM public.wa_link_client(r.id); END LOOP;
END $$;
