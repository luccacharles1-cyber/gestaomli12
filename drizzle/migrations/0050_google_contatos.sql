-- Google Contatos: salva na agenda Google da loja (sincronizada com o iPhone) o nome e o telefone de
-- quem chama no WhatsApp. A mensagem só ENFILEIRA (gatilho, sem rede); quem fala com o Google é a
-- tarefa agendada google-contacts-sync. Google fora do ar nunca impede a mensagem de chegar ao CRM.

-- Telefone no formato internacional E.164 ("+5511987654321"). A Meta entrega celulares brasileiros
-- sem o nono dígito (55 + DDD + 8 começando em 6–9): ele é recolocado, como em formatWhatsAppPhone.
-- Sem telefone utilizável (ex.: identificador de usuário sem número) → NULL.
CREATE OR REPLACE FUNCTION public.wa_phone_e164(_phone text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  WITH r AS (SELECT btrim(coalesce(_phone, '')) AS raw),
       d AS (SELECT raw, regexp_replace(raw, '\D', '', 'g') AS v FROM r),
       e AS (
         SELECT CASE
           WHEN raw !~ '^\+?[0-9 ().-]+$' THEN NULL                       -- tem letras: não é telefone
           WHEN length(v) < 10 OR length(v) > 15 THEN NULL
           WHEN length(v) = 11 AND substr(v, 3, 1) = '9' THEN '55' || v   -- DDD + celular sem DDI
           WHEN length(v) = 10 AND substr(v, 3, 1) BETWEEN '2' AND '5' THEN '55' || v  -- DDD + fixo
           ELSE v END AS v
         FROM d)
  SELECT CASE
    WHEN v IS NULL THEN NULL
    WHEN v LIKE '55%' AND length(v) = 12 AND substr(v, 5, 1) BETWEEN '6' AND '9'
      THEN '+55' || substr(v, 3, 2) || '9' || right(v, 8)
    ELSE '+' || v END
  FROM e
$$;

-- Conta Google conectada por loja. Sem token aqui: membros leem o estado da conexão.
CREATE TABLE public.google_contacts_connections (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  google_sub text NOT NULL,                 -- identificador fixo da conta Google (destino dos contatos)
  google_email text,
  status text NOT NULL DEFAULT 'conectado' CHECK (status IN ('conectado', 'erro', 'expirado', 'desconectado')),
  status_reason text,
  connected_by uuid,
  connected_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz,
  last_sync_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Uma conta Google atende uma única loja: uma loja nunca grava na agenda de outra.
CREATE UNIQUE INDEX google_contacts_connections_sub_uq
  ON public.google_contacts_connections (google_sub) WHERE status <> 'desconectado';
ALTER TABLE public.google_contacts_connections ENABLE ROW LEVEL SECURITY;
CREATE POLICY "members read google contacts connection" ON public.google_contacts_connections
  FOR SELECT TO authenticated USING (public.is_store_member(store_id));

-- Tokens OAuth: sem política nenhuma; só o servidor (service_role) lê e grava.
CREATE TABLE public.google_contacts_credentials (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  refresh_token text NOT NULL,
  access_token text,
  access_expires_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.google_contacts_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.google_contacts_credentials FROM anon, authenticated;

-- Fila e registro: uma linha por conta Google de destino + telefone. Mensagens simultâneas e
-- reenvios do webhook caem na mesma linha, então o contato é criado uma vez só.
CREATE TABLE public.google_contact_sync (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  google_sub text NOT NULL,
  phone_e164 text,                           -- NULL: o WhatsApp não informou telefone (pendência)
  conversation_id uuid REFERENCES public.conversations(id) ON DELETE SET NULL,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pendente'
    CHECK (status IN ('pendente', 'processando', 'criado', 'existente', 'erro', 'sem_telefone')),
  resource_name text,                        -- people/c123… do contato no Google
  saved_name text,                           -- nome gravado (criado) ou encontrado (existente)
  attempts int NOT NULL DEFAULT 0,
  uncertain boolean NOT NULL DEFAULT false,  -- a criação pode ter chegado ao Google sem resposta
  last_error text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX google_contact_sync_phone_uq
  ON public.google_contact_sync (google_sub, phone_e164) WHERE phone_e164 IS NOT NULL;
CREATE UNIQUE INDEX google_contact_sync_nophone_uq
  ON public.google_contact_sync (google_sub, conversation_id) WHERE phone_e164 IS NULL;
CREATE INDEX google_contact_sync_due_idx
  ON public.google_contact_sync (next_attempt_at) WHERE status IN ('pendente', 'processando', 'erro');
CREATE INDEX google_contact_sync_store_idx ON public.google_contact_sync (store_id, created_at DESC);
ALTER TABLE public.google_contact_sync ENABLE ROW LEVEL SECURITY;
-- Telefones e nomes de clientes: só quem gerencia a equipe da loja vê o registro. Sem escrita pelo app.
CREATE POLICY "team managers read google contact sync" ON public.google_contact_sync
  FOR SELECT TO authenticated USING (public.has_store_permission(store_id, 'manage_team'));
GRANT SELECT ON public.google_contacts_connections, public.google_contact_sync TO authenticated;
GRANT ALL ON public.google_contacts_connections, public.google_contacts_credentials, public.google_contact_sync TO service_role;

-- Enfileira a partir de uma conversa (usado pelo gatilho e pela inclusão de conversas recentes).
CREATE OR REPLACE FUNCTION public.google_contacts_enqueue_conversation(_conversation uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c record; v_sub text; v_phone text;
BEGIN
  SELECT id, store_id, channel, phone, client_id INTO c FROM conversations WHERE id = _conversation;
  IF NOT FOUND OR c.channel <> 'whatsapp' THEN RETURN; END IF;
  SELECT google_sub INTO v_sub FROM google_contacts_connections
   WHERE store_id = c.store_id AND status <> 'desconectado';
  IF v_sub IS NULL THEN RETURN; END IF;     -- loja sem Google conectado: nada a fazer
  v_phone := wa_phone_e164(c.phone);
  INSERT INTO google_contact_sync (store_id, google_sub, phone_e164, conversation_id, client_id, status, last_error)
  VALUES (c.store_id, v_sub, v_phone, c.id, c.client_id,
          CASE WHEN v_phone IS NULL THEN 'sem_telefone' ELSE 'pendente' END,
          CASE WHEN v_phone IS NULL THEN 'O WhatsApp não informou o telefone deste contato.' END)
  ON CONFLICT DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION public.google_contacts_enqueue_conversation(uuid) FROM PUBLIC, anon, authenticated;

-- Gatilho em mensagens: só mensagens RECEBIDAS de clientes (não confirmações, não envios da loja,
-- não reações) e recentes (históricos importados não disparam). Roda depois de
-- crm_capture_whatsapp_lead (ordem alfabética), então o cliente do CRM já existe. Nunca falha a mensagem.
CREATE OR REPLACE FUNCTION public.google_contacts_enqueue()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.direction <> 'in' OR NEW.type = 'reaction'
     OR coalesce(NEW.provider_at, NEW.created_at) < now() - interval '1 day' THEN
    RETURN NEW;
  END IF;
  BEGIN
    PERFORM google_contacts_enqueue_conversation(NEW.conversation_id);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'google_contacts_enqueue (conversa %): %', NEW.conversation_id, SQLERRM;
  END;
  RETURN NEW;
END $$;
CREATE TRIGGER google_contacts_enqueue AFTER INSERT ON public.messages
  FOR EACH ROW WHEN (NEW.direction = 'in') EXECUTE FUNCTION public.google_contacts_enqueue();

-- Nome do CRM para a conversa: o cliente vinculado; senão o único cliente da loja com o mesmo número.
-- O nome provisório do lead automático ("WhatsApp +55…") não conta.
CREATE OR REPLACE FUNCTION public.google_contacts_crm_name(_store uuid, _conversation uuid, _client uuid, _phone text)
RETURNS TABLE (client_id uuid, crm_name text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH linked AS (
    SELECT cl.id, cl.name FROM clients cl
     WHERE cl.store_id = _store
       AND cl.id = coalesce(_client, (SELECT cv.client_id FROM conversations cv WHERE cv.id = _conversation))
  ), matched AS (
    SELECT cl.id, cl.name FROM clients cl
     WHERE cl.store_id = _store AND cl.whatsapp IS NOT NULL AND wa_phone_key(cl.whatsapp) = wa_phone_key(_phone)
  ), pick AS (
    SELECT id, name FROM linked
    UNION ALL
    SELECT id, name FROM matched WHERE NOT EXISTS (SELECT 1 FROM linked) AND (SELECT count(*) FROM matched) = 1
  )
  SELECT id, lead_registered_name(name) FROM pick LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.google_contacts_crm_name(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;

-- Reivindica itens vencidos (só service_role). Lock por linha + SKIP LOCKED: duas execuções paralelas
-- nunca pegam o mesmo telefone. Um item preso em "processando" (queda no meio) volta como incerto,
-- e o servidor procura o número no Google antes de criar.
CREATE OR REPLACE FUNCTION public.google_contacts_claim(_store uuid DEFAULT NULL, _limit int DEFAULT 25)
RETURNS TABLE (id uuid, store_id uuid, google_sub text, phone_e164 text, attempt int, uncertain boolean,
               client_id uuid, crm_name text, profile_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN QUERY
  WITH picked AS (
    SELECT s.id FROM google_contact_sync s
     WHERE s.status IN ('pendente', 'processando', 'erro')
       AND s.phone_e164 IS NOT NULL
       AND s.attempts < 8
       AND s.next_attempt_at <= now()
       AND (s.locked_until IS NULL OR s.locked_until < now())
       AND (_store IS NULL OR s.store_id = _store)
       AND EXISTS (SELECT 1 FROM google_contacts_connections g
                    WHERE g.store_id = s.store_id AND g.google_sub = s.google_sub AND g.status IN ('conectado', 'erro'))
     ORDER BY s.next_attempt_at
     LIMIT greatest(1, least(_limit, 100))
     FOR UPDATE OF s SKIP LOCKED
  ), upd AS (
    UPDATE google_contact_sync s
       SET uncertain = s.uncertain OR s.status = 'processando',
           status = 'processando', attempts = s.attempts + 1,
           locked_until = now() + interval '3 minutes', updated_at = now()
      FROM picked WHERE s.id = picked.id
    RETURNING s.*
  )
  SELECT u.id, u.store_id, u.google_sub, u.phone_e164, u.attempts, u.uncertain,
         n.client_id, n.crm_name, nullif(btrim(cv.contact_name), '')
    FROM upd u
    LEFT JOIN conversations cv ON cv.id = u.conversation_id
    LEFT JOIN LATERAL google_contacts_crm_name(u.store_id, u.conversation_id, u.client_id, u.phone_e164) n ON true;
END $$;
REVOKE ALL ON FUNCTION public.google_contacts_claim(uuid, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.google_contacts_claim(uuid, int) TO service_role;

-- Resultado de um item (só service_role):
--   criado / existente → registra o contato do Google (existente: o nome da agenda é preservado)
--   erro     → nova tentativa com espera crescente (até 8 tentativas; depois, "Tentar de novo" na tela)
--   incerto  → a criação pode ter chegado ao Google: volta em 5 min e procura antes de criar
--   expirado → acesso revogado/expirado: conexão marcada e o item espera a reconexão
CREATE OR REPLACE FUNCTION public.google_contacts_finish(_id uuid, _result text, _resource text DEFAULT NULL,
                                                         _name text DEFAULT NULL, _client uuid DEFAULT NULL,
                                                         _error text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r google_contact_sync;
BEGIN
  SELECT * INTO r FROM google_contact_sync WHERE id = _id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF _result IN ('criado', 'existente') THEN
    UPDATE google_contact_sync SET status = _result, resource_name = _resource, saved_name = left(_name, 200),
           client_id = coalesce(_client, client_id), uncertain = false, last_error = NULL,
           locked_until = NULL, synced_at = now(), updated_at = now()
     WHERE id = _id;
    UPDATE google_contacts_connections SET last_sync_at = now(), checked_at = now(),
           status = CASE WHEN status = 'erro' THEN 'conectado' ELSE status END,
           status_reason = CASE WHEN status = 'erro' THEN NULL ELSE status_reason END
     WHERE store_id = r.store_id AND google_sub = r.google_sub;
  ELSIF _result = 'erro' THEN
    UPDATE google_contact_sync SET status = 'erro', last_error = left(_error, 500), locked_until = NULL,
           next_attempt_at = now() + least(interval '6 hours', interval '1 minute' * power(2, r.attempts)),
           updated_at = now()
     WHERE id = _id;
  ELSIF _result = 'incerto' THEN
    UPDATE google_contact_sync SET status = 'pendente', uncertain = true, last_error = left(_error, 500),
           locked_until = NULL, next_attempt_at = now() + interval '5 minutes', updated_at = now()
     WHERE id = _id;
  ELSIF _result = 'expirado' THEN
    UPDATE google_contact_sync SET status = 'pendente', attempts = greatest(r.attempts - 1, 0),
           last_error = left(_error, 500), locked_until = NULL, next_attempt_at = now(), updated_at = now()
     WHERE id = _id;
    UPDATE google_contacts_connections SET status = 'expirado', status_reason = left(_error, 500),
           checked_at = now(), updated_at = now()
     WHERE store_id = r.store_id AND google_sub = r.google_sub AND status <> 'desconectado';
  ELSE
    RAISE EXCEPTION 'Resultado inválido: %', _result;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.google_contacts_finish(uuid, text, text, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.google_contacts_finish(uuid, text, text, text, uuid, text) TO service_role;

-- Tela (proprietário ou gerente com equipe): devolve à fila os itens com erro.
CREATE OR REPLACE FUNCTION public.google_contacts_retry(_store uuid)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int;
BEGIN
  IF NOT has_store_permission(_store, 'manage_team') THEN RAISE EXCEPTION 'Sem permissão.'; END IF;
  UPDATE google_contact_sync SET status = 'pendente', attempts = 0, next_attempt_at = now(),
         locked_until = NULL, updated_at = now()
   WHERE store_id = _store AND status = 'erro';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.google_contacts_retry(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.google_contacts_retry(uuid) TO authenticated;

-- Tela: inclui na fila quem conversou nos últimos N dias (ex.: logo depois de conectar a conta).
CREATE OR REPLACE FUNCTION public.google_contacts_enqueue_recent(_store uuid, _days int DEFAULT 30)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c record; before int; after int;
BEGIN
  IF NOT has_store_permission(_store, 'manage_team') THEN RAISE EXCEPTION 'Sem permissão.'; END IF;
  SELECT count(*) INTO before FROM google_contact_sync WHERE store_id = _store;
  FOR c IN SELECT id FROM conversations
            WHERE store_id = _store AND channel = 'whatsapp'
              AND last_inbound_at >= now() - make_interval(days => greatest(1, least(_days, 90)))
  LOOP
    PERFORM google_contacts_enqueue_conversation(c.id);
  END LOOP;
  SELECT count(*) INTO after FROM google_contact_sync WHERE store_id = _store;
  RETURN after - before;
END $$;
REVOKE ALL ON FUNCTION public.google_contacts_enqueue_recent(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.google_contacts_enqueue_recent(uuid, int) TO authenticated;
