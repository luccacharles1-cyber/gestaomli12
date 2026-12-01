-- CRM: lead automático. Quando um número que não é cliente da loja manda mensagem pelo WhatsApp,
-- o cliente é cadastrado (nome do perfil do WhatsApp, telefone, origem "WhatsApp") e nasce uma
-- negociação em "Novo contato", com o dono da loja como responsável, ligada à conversa.
-- Regras: só mensagens recebidas e recentes (reprocessar eventos antigos não cria leads); número já
-- cadastrado não vira lead (com um cadastro, wa_link_client já liga a conversa; com dois ou mais, o
-- Atendimento pede para escolher); qualquer erro aqui nunca impede a mensagem de ser gravada.

CREATE OR REPLACE FUNCTION public.crm_capture_whatsapp_lead() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c record; v_owner uuid; v_client uuid; v_opp uuid; n int;
BEGIN
  IF NEW.direction <> 'in' OR coalesce(NEW.provider_at, NEW.created_at) < now() - interval '1 day' THEN
    RETURN NEW;
  END IF;
  BEGIN
    -- Trava a conversa: duas mensagens simultâneas do mesmo número novo não criam dois cadastros.
    SELECT id, store_id, channel, phone, contact_name, client_id INTO c
      FROM conversations WHERE id = NEW.conversation_id FOR UPDATE;
    IF NOT FOUND OR c.client_id IS NOT NULL OR c.channel <> 'whatsapp' THEN RETURN NEW; END IF;

    SELECT count(*) INTO n FROM clients
     WHERE store_id = c.store_id AND whatsapp IS NOT NULL AND wa_phone_key(whatsapp) = wa_phone_key(c.phone);
    IF n > 0 THEN RETURN NEW; END IF;

    SELECT user_id INTO v_owner FROM store_members
     WHERE store_id = c.store_id AND role = 'owner' ORDER BY created_at LIMIT 1;
    IF v_owner IS NULL THEN RETURN NEW; END IF;

    INSERT INTO clients (store_id, name, whatsapp, origin, notes, created_by)
    VALUES (c.store_id, left(coalesce(nullif(btrim(c.contact_name), ''), 'WhatsApp +' || c.phone), 200), c.phone,
            'WhatsApp', 'Cadastro automático: primeira mensagem pelo WhatsApp.', NULL)
    RETURNING id INTO v_client;

    INSERT INTO opportunities (store_id, client_id, owner_id, stage, notes, created_by)
    VALUES (c.store_id, v_client, v_owner, 'novo', 'Lead automático: chamou a loja pelo WhatsApp.', NULL)
    RETURNING id INTO v_opp;

    UPDATE conversations SET client_id = v_client, opportunity_id = coalesce(opportunity_id, v_opp) WHERE id = c.id;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'crm_capture_whatsapp_lead (conversa %): %', NEW.conversation_id, SQLERRM;
  END;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.crm_capture_whatsapp_lead() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER crm_capture_whatsapp_lead AFTER INSERT ON public.messages
FOR EACH ROW WHEN (NEW.direction = 'in') EXECUTE FUNCTION public.crm_capture_whatsapp_lead();
