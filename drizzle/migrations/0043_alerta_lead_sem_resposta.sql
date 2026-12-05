-- Alerta de lead sem resposta humana (Pushcut no iPhone).
-- Um "período sem resposta" de uma conversa do WhatsApp começa na primeira mensagem do cliente
-- depois da última resposta humana (enviada pelo CRM ou pelo WhatsApp Business do celular/Web, que
-- chega como eco) e termina quando alguém responde. Respostas automáticas (saudação, ausência) não
-- encerram o período. Após 10 minutos, a tarefa agendada da Netlify reivindica o período aqui
-- (no máximo um alerta por período, mesmo com duas verificações ao mesmo tempo), envia ao Pushcut
-- e registra o resultado. Nada aqui altera mensagens, conversas, CRM, estoque ou financeiro.

CREATE TABLE public.lead_reply_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  pending_since timestamptz NOT NULL,
  -- enviando: reivindicado por uma verificação; enviado: Pushcut aceitou; erro: Pushcut recusou
  -- (nova tentativa, até 3); incerto: sem confirmação (queda/tempo esgotado) — nunca reenviado.
  status text NOT NULL DEFAULT 'enviando' CHECK (status IN ('enviando','enviado','erro','incerto')),
  attempts int NOT NULL DEFAULT 1,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, pending_since)
);
CREATE INDEX lead_reply_alerts_store ON public.lead_reply_alerts (store_id, status, claimed_at);
GRANT SELECT ON public.lead_reply_alerts TO authenticated;
GRANT ALL ON public.lead_reply_alerts TO service_role;
ALTER TABLE public.lead_reply_alerts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "attendants read lead alerts" ON public.lead_reply_alerts FOR SELECT TO authenticated
  USING (public.has_store_permission(store_id, 'attend_chats'));

-- Busca de textos repetidos enviados pelo celular (eco), usada para reconhecer respostas automáticas.
CREATE INDEX IF NOT EXISTS messages_echo_body ON public.messages (store_id, md5(body))
  WHERE direction = 'out' AND sent_by IS NULL AND client_token IS NULL AND body IS NOT NULL;

-- Mensagem enviada até 5 s depois de uma mensagem do cliente na mesma conversa.
CREATE OR REPLACE FUNCTION public.wa_sent_right_after_inbound(_conv uuid, _at timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM messages i WHERE i.conversation_id = _conv AND i.direction = 'in'
                  AND i.created_at BETWEEN _at - interval '5 seconds' AND _at)
$$;
REVOKE ALL ON FUNCTION public.wa_sent_right_after_inbound(uuid, timestamptz) FROM PUBLIC, anon, authenticated;

-- Resposta automática do WhatsApp Business (saudação, mensagem de ausência): a Meta entrega o eco
-- sem nenhum indicador de "automática". Reconhecemos pelo comportamento: o mesmo texto (15+ caracteres),
-- saído do celular em até 5 s depois de uma mensagem do cliente, em 3 ou mais conversas da loja nos
-- últimos 90 dias. Envios do CRM (sent_by) nunca são automáticos.
CREATE OR REPLACE FUNCTION public.wa_is_automatic_reply(_msg public.messages) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF _msg.direction <> 'out' OR _msg.sent_by IS NOT NULL OR _msg.client_token IS NOT NULL
     OR _msg.body IS NULL OR length(_msg.body) < 15
     OR NOT wa_sent_right_after_inbound(_msg.conversation_id, _msg.created_at) THEN
    RETURN false;
  END IF;
  RETURN (SELECT count(DISTINCT o.conversation_id) FROM messages o
           WHERE o.store_id = _msg.store_id AND o.direction = 'out' AND o.sent_by IS NULL AND o.client_token IS NULL
             AND o.body IS NOT NULL AND md5(o.body) = md5(_msg.body) AND o.body = _msg.body
             AND o.created_at > now() - interval '90 days'
             AND wa_sent_right_after_inbound(o.conversation_id, o.created_at)) >= 3;
END $$;
REVOKE ALL ON FUNCTION public.wa_is_automatic_reply(public.messages) FROM PUBLIC, anon, authenticated;

-- Momento da última resposta humana da conversa (CRM ou celular), ignorando envios que falharam,
-- mensagens apagadas e respostas automáticas.
CREATE OR REPLACE FUNCTION public.lead_last_human_reply(_conv uuid) RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE m messages;
BEGIN
  FOR m IN SELECT * FROM messages WHERE conversation_id = _conv AND direction = 'out'
             AND status <> 'failed' AND revoked_at IS NULL ORDER BY created_at DESC LOOP
    IF NOT wa_is_automatic_reply(m) THEN RETURN m.created_at; END IF;
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.lead_last_human_reply(uuid) FROM PUBLIC, anon, authenticated;

-- Início do período sem resposta: a PRIMEIRA mensagem do cliente após a última resposta humana
-- (mensagens seguidas não reiniciam a contagem; reações não abrem período). NULL = nada pendente.
-- Regra única, usada pelo alerta (lead_alert_claim) e pelo filtro "Sem resposta" do Atendimento.
CREATE OR REPLACE FUNCTION public.lead_first_unanswered(_conv uuid, _last_human timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT min(m.created_at) FROM messages m
   WHERE m.conversation_id = _conv AND m.direction = 'in' AND m.type <> 'reaction'
     AND m.created_at > coalesce(_last_human, '-infinity'::timestamptz)
$$;
REVOKE ALL ON FUNCTION public.lead_first_unanswered(uuid, timestamptz) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.lead_pending_since(_conv uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.lead_first_unanswered(_conv, public.lead_last_human_reply(_conv))
$$;
REVOKE ALL ON FUNCTION public.lead_pending_since(uuid) FROM PUBLIC, anon, authenticated;

-- Nome cadastrado do cliente; o provisório do lead automático ("WhatsApp +55…") não conta como nome.
-- NULL = sem nome: as telas e o alerta mostram o número do WhatsApp formatado.
CREATE OR REPLACE FUNCTION public.lead_registered_name(_name text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN btrim(coalesce(_name, '')) = '' OR _name ~ '^WhatsApp \+?[0-9]+$' THEN NULL ELSE btrim(_name) END
$$;

-- Reivindica os alertas a enviar agora (só para o servidor). Confere a pendência no mesmo instante
-- da reivindicação: conversa já respondida não é alertada. Um alerta por período sem resposta:
-- trava consultiva por conversa + UNIQUE (conversa, início) impedem duplicar entre execuções paralelas.
CREATE OR REPLACE FUNCTION public.lead_alert_claim(_store uuid, _wait interval DEFAULT interval '10 minutes',
                                                   _max_age interval DEFAULT interval '3 hours')
RETURNS TABLE (alert_id uuid, conv_id uuid, client_name text, phone text, waiting_since timestamptz, attempt int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c record; lh timestamptz; ps timestamptz; a record; v_id uuid; v_att int; v_ps timestamptz;
BEGIN
  -- Reivindicação antiga sem resultado (função caiu no meio do envio): não reenvia, para nunca duplicar.
  UPDATE lead_reply_alerts r SET status = 'incerto', last_error = coalesce(r.last_error, 'Sem confirmação do envio')
   WHERE r.store_id = _store AND r.status = 'enviando' AND r.claimed_at < now() - interval '5 minutes';
  IF NOT store_access_ok(_store) THEN RETURN; END IF;

  FOR c IN SELECT cv.id, cv.phone AS cphone, cl.name AS cname
             FROM conversations cv LEFT JOIN clients cl ON cl.id = cv.client_id
            WHERE cv.store_id = _store AND cv.channel = 'whatsapp' AND cv.last_inbound_at >= now() - _max_age LOOP
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(hashtextextended('lead_alert:' || c.id::text, 0));
    lh := lead_last_human_reply(c.id);
    ps := lead_first_unanswered(c.id, lh);
    CONTINUE WHEN ps IS NULL OR ps > now() - _wait OR ps < now() - _max_age;

    v_id := NULL;
    SELECT r.id, r.status, r.attempts, r.pending_since INTO a FROM lead_reply_alerts r
     WHERE r.conversation_id = c.id AND r.pending_since > coalesce(lh, '-infinity'::timestamptz)
     ORDER BY r.created_at DESC LIMIT 1;
    IF NOT FOUND THEN
      INSERT INTO lead_reply_alerts (store_id, conversation_id, pending_since) VALUES (_store, c.id, ps)
        ON CONFLICT ON CONSTRAINT lead_reply_alerts_conversation_id_pending_since_key DO NOTHING
        RETURNING id, attempts, pending_since INTO v_id, v_att, v_ps;
    ELSIF a.status = 'erro' AND a.attempts < 3 THEN
      UPDATE lead_reply_alerts r SET status = 'enviando', attempts = r.attempts + 1, claimed_at = now()
       WHERE r.id = a.id AND r.status = 'erro' RETURNING r.id, r.attempts, r.pending_since INTO v_id, v_att, v_ps;
    END IF;
    CONTINUE WHEN v_id IS NULL;

    alert_id := v_id;
    conv_id := c.id;
    client_name := lead_registered_name(c.cname);
    phone := c.cphone;
    waiting_since := v_ps;
    attempt := v_att;
    RETURN NEXT;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.lead_alert_claim(uuid, interval, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lead_alert_claim(uuid, interval, interval) TO service_role;

-- Resultado do envio: 'enviado' | 'erro' (recusado, pode tentar de novo) | 'incerto' (nunca reenviado).
CREATE OR REPLACE FUNCTION public.lead_alert_finish(_id uuid, _result text, _error text DEFAULT NULL) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  UPDATE lead_reply_alerts SET
    status = CASE WHEN _result IN ('enviado','erro') THEN _result ELSE 'incerto' END,
    sent_at = CASE WHEN _result = 'enviado' THEN now() END,
    last_error = left(_error, 500)
  WHERE id = _id AND status = 'enviando'
$$;
REVOKE ALL ON FUNCTION public.lead_alert_finish(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lead_alert_finish(uuid, text, text) TO service_role;
