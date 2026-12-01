-- Instagram Direct no Atendimento/CRM (API do Instagram com Login do Instagram, sem Página do Facebook).
-- Reaproveita conversations/messages do WhatsApp com channel = 'instagram':
--   conversations.phone        = IGSID do cliente (identificador do Instagram no contexto da conta conectada)
--   conversations.contact_username = @ do cliente, quando a Meta informa
--   messages.wa_message_id     = mid da Meta (único: reenvio do webhook e eco de resposta não duplicam)
-- A conexão (instagram_connections) é lida por membros da loja e nunca traz o token; o token fica em
-- instagram_credentials, sem nenhuma política (só o servidor, com service_role, lê). Conversas e mensagens
-- continuam protegidas por has_store_permission(store_id, 'attend_chats').

ALTER TABLE public.conversations ADD COLUMN IF NOT EXISTS contact_username text;
CREATE INDEX IF NOT EXISTS conversations_store_channel ON public.conversations (store_id, channel, last_message_at DESC);

-- Lead a partir do Instagram: o IGSID evita cadastrar a mesma pessoa duas vezes na loja.
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS instagram_id text, ADD COLUMN IF NOT EXISTS instagram_username text;
CREATE UNIQUE INDEX IF NOT EXISTS clients_store_instagram_id ON public.clients (store_id, instagram_id) WHERE instagram_id IS NOT NULL;

CREATE TABLE public.instagram_connections (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  ig_user_id text NOT NULL UNIQUE,          -- ID da conta profissional (entry.id / recipient.id dos webhooks)
  ig_scoped_id text,                        -- id devolvido em /me (pode diferir do user_id)
  username text,
  name text,
  status text NOT NULL DEFAULT 'conectado' CHECK (status IN ('conectado','erro','expirado','desconectado')),
  status_reason text,
  token_expires_at timestamptz,
  history_imported_at timestamptz,
  history_note text,
  last_webhook_at timestamptz,
  connected_by uuid,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.instagram_credentials (
  store_id uuid PRIMARY KEY REFERENCES public.instagram_connections(store_id) ON DELETE CASCADE,
  access_token text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.instagram_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id text NOT NULL UNIQUE,         -- hash do corpo + posição: reenvio da Meta não reprocessa
  ig_user_id text,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  processing_error text,
  attempts integer NOT NULL DEFAULT 0
);

GRANT SELECT ON public.instagram_connections TO authenticated;
GRANT ALL ON public.instagram_connections, public.instagram_credentials, public.instagram_webhook_events TO service_role;
ALTER TABLE public.instagram_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instagram_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instagram_webhook_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "members read instagram connection" ON public.instagram_connections FOR SELECT TO authenticated USING (public.is_store_member(store_id));

-- Grava uma mensagem do Instagram (webhook, eco, histórico ou envio do CRM). Idempotente pelo mid:
-- se a mensagem já existe (ex.: resposta enviada pelo CRM que volta como eco), só completa os dados,
-- sem trocar quem enviou. Só o servidor chama (service_role).
CREATE OR REPLACE FUNCTION public.ig_store_message(
  _store uuid, _igsid text, _direction text, _mid text, _body text, _type text, _sent_at timestamptz,
  _name text, _username text, _sent_by uuid, _client_token uuid, _count_unread boolean
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE conv uuid; mid uuid; existed boolean;
BEGIN
  IF _direction NOT IN ('in','out') OR coalesce(_igsid, '') = '' OR coalesce(_mid, '') = '' THEN RAISE EXCEPTION 'Mensagem do Instagram inválida.'; END IF;
  INSERT INTO conversations (store_id, channel, phone, contact_name, contact_username)
  VALUES (_store, 'instagram', _igsid, nullif(btrim(_name), ''), nullif(btrim(_username), ''))
  ON CONFLICT (store_id, channel, phone) DO UPDATE
    SET contact_name = coalesce(nullif(btrim(EXCLUDED.contact_name), ''), conversations.contact_name),
        contact_username = coalesce(nullif(btrim(EXCLUDED.contact_username), ''), conversations.contact_username)
  RETURNING id INTO conv;

  existed := EXISTS (SELECT 1 FROM messages WHERE wa_message_id = _mid);
  INSERT INTO messages (store_id, conversation_id, direction, wa_message_id, client_token, type, body, status, sent_by, sent_at, provider_at, created_at)
  VALUES (_store, conv, _direction, _mid, _client_token, coalesce(nullif(_type, ''), 'text'), _body,
          CASE WHEN _direction = 'in' THEN 'received' ELSE 'sent' END, _sent_by,
          CASE WHEN _direction = 'out' THEN coalesce(_sent_at, now()) END, coalesce(_sent_at, now()), coalesce(_sent_at, now()))
  ON CONFLICT (wa_message_id) DO UPDATE
    SET body = coalesce(messages.body, EXCLUDED.body),
        -- eco que chegou antes de o CRM gravar a resposta: o vendedor continua identificado
        sent_by = coalesce(messages.sent_by, EXCLUDED.sent_by),
        client_token = coalesce(messages.client_token, EXCLUDED.client_token),
        status = CASE WHEN messages.status IN ('pending','unknown','failed') THEN 'sent' ELSE messages.status END,
        provider_at = coalesce(messages.provider_at, EXCLUDED.provider_at)
  RETURNING id INTO mid;

  IF NOT existed THEN
    UPDATE conversations SET
      last_message_at = greatest(coalesce(last_message_at, '-infinity'), coalesce(_sent_at, now())),
      last_message_preview = CASE WHEN coalesce(_sent_at, now()) >= coalesce(last_message_at, '-infinity') THEN left(coalesce(_body, '[' || coalesce(_type, 'mensagem') || ']'), 120) ELSE last_message_preview END,
      last_inbound_at = CASE WHEN _direction = 'in' THEN greatest(coalesce(last_inbound_at, '-infinity'), coalesce(_sent_at, now())) ELSE last_inbound_at END,
      unread_count = unread_count + CASE WHEN _direction = 'in' AND _count_unread THEN 1 ELSE 0 END
    WHERE id = conv;
  END IF;
  RETURN mid;
END $$;
REVOKE ALL ON FUNCTION public.ig_store_message(uuid, text, text, text, text, text, timestamptz, text, text, uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ig_store_message(uuid, text, text, text, text, text, timestamptz, text, text, uuid, uuid, boolean) TO service_role;
