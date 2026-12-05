-- Atendimento: filtro "Sem resposta". Lista as conversas do WhatsApp da loja em que o cliente espera
-- uma resposta humana, pela MESMA regra do alerta do Pushcut (lead_pending_since, 0043): desde a
-- primeira mensagem do cliente após a última resposta humana (CRM ou celular); saudação/bot não
-- encerra a espera. Entra na fila na hora (os 10 minutos valem só para o alerta) e inclui o histórico
-- já sincronizado. Só leitura; exige permissão de atendimento na loja (e acesso ativo da loja).

CREATE OR REPLACE FUNCTION public.lead_pending_conversations(_store uuid)
RETURNS TABLE (conv_id uuid, client_name text, phone text, waiting_since timestamptz,
               last_inbound_preview text, last_inbound_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
#variable_conflict use_column
BEGIN
  IF NOT has_store_permission(_store, 'attend_chats') THEN RETURN; END IF;
  RETURN QUERY
  SELECT cv.id, lead_registered_name(cl.name), cv.phone, p.ps, li.preview, li.at
    FROM conversations cv
    LEFT JOIN clients cl ON cl.id = cv.client_id
    CROSS JOIN LATERAL (SELECT lead_pending_since(cv.id) AS ps) p
    LEFT JOIN LATERAL (
      SELECT left(CASE WHEN m.revoked_at IS NOT NULL THEN 'Mensagem apagada'
                       ELSE coalesce(nullif(btrim(m.body), ''), '[' || m.type || ']') END, 160) AS preview,
             m.created_at AS at
        FROM messages m
       WHERE m.conversation_id = cv.id AND m.direction = 'in' AND m.type <> 'reaction'
       ORDER BY m.created_at DESC LIMIT 1) li ON true
   WHERE cv.store_id = _store AND cv.channel = 'whatsapp' AND cv.last_inbound_at IS NOT NULL AND p.ps IS NOT NULL
   ORDER BY p.ps, cv.id;
END $$;
REVOKE ALL ON FUNCTION public.lead_pending_conversations(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lead_pending_conversations(uuid) TO authenticated, service_role;
