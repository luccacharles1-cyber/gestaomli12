-- Painel do Vendedor.
-- O papel "seller" (Vendedor) passa a ser o perfil de atendimento: só Atendimento + CRM do atendimento.
--   * Para o Vendedor, has_store_permission só responde 'attend_chats' e is_store_member é falso: todo
--     o resto da loja (estoque, vendas, financeiro, custos, avaliações, importações, equipe, configurações)
--     fica fechado pelas políticas que já existem. Abrimos só o que o atendimento precisa, com regras próprias.
--   * Conversas: o Vendedor vê as que são dele e as sem responsável; a gestão (proprietário e demais
--     perfis com atendimento) vê todas. Assumir é atômico (só o primeiro consegue); redistribuir é da gestão
--     (proprietário ou manage_team). Toda troca de responsável fica em conversation_assignments.
--   * Membros podem ser desativados sem apagar nada: perdem todo o acesso; conversas deles voltam a
--     "Sem responsável" (registrado). Proprietários não são desativados (use remove_owner).
-- Os vendedores que já existiam viram Gerente com as mesmas permissões (nada muda para eles).

UPDATE public.store_members SET role = 'manager' WHERE role = 'seller';
UPDATE public.store_invites SET role = 'manager' WHERE role = 'seller' AND accepted_at IS NULL AND revoked_at IS NULL;

ALTER TABLE public.store_members ADD COLUMN IF NOT EXISTS deactivated_at timestamptz;
ALTER TABLE public.store_members ADD COLUMN IF NOT EXISTS deactivated_by uuid;
ALTER TABLE public.conversations ADD COLUMN IF NOT EXISTS assigned_at timestamptz;
ALTER TABLE public.conversations ADD COLUMN IF NOT EXISTS assigned_by uuid;
CREATE INDEX IF NOT EXISTS conversations_assigned ON public.conversations (store_id, assigned_to);

-- ---------------------------------------------------------------- funções de acesso
-- Papel do usuário atual na loja (NULL = não é membro ativo).
CREATE OR REPLACE FUNCTION public.my_store_role(_store_id uuid) RETURNS public.store_role
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT role FROM store_members WHERE store_id = _store_id AND user_id = auth.uid() AND deactivated_at IS NULL
$$;
REVOKE ALL ON FUNCTION public.my_store_role(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_store_role(uuid) TO authenticated, service_role;

-- Membro com acesso aos módulos da loja: ativo e não Vendedor.
CREATE OR REPLACE FUNCTION public.is_store_member(_store_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.store_members WHERE store_id = _store_id AND user_id = auth.uid()
                  AND deactivated_at IS NULL AND role <> 'seller')
     AND public.store_access_ok(_store_id)
$$;

-- Leituras de loja/equipe/assinatura/avisos (sem o bloqueio de acesso da loja): membro ativo, qualquer papel.
CREATE OR REPLACE FUNCTION public.is_store_member_any(_store_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.store_members WHERE store_id = _store_id AND user_id = auth.uid() AND deactivated_at IS NULL)
$$;

CREATE OR REPLACE FUNCTION public.is_store_owner(_store_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.store_members WHERE store_id = _store_id AND user_id = auth.uid()
                  AND role = 'owner' AND deactivated_at IS NULL)
     AND public.store_access_ok(_store_id)
$$;

CREATE OR REPLACE FUNCTION public.has_store_permission(_store_id uuid, _perm text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.store_access_ok(_store_id) AND EXISTS (
    SELECT 1 FROM public.store_members m
    WHERE m.store_id = _store_id AND m.user_id = auth.uid() AND m.deactivated_at IS NULL
      AND (m.role = 'owner'
           OR (m.role = 'seller' AND _perm = 'attend_chats')
           OR (m.role <> 'seller' AND CASE _perm
        WHEN 'view_costs' THEN m.can_view_costs
        WHEN 'view_finance' THEN m.can_view_finance
        WHEN 'give_discounts' THEN m.can_give_discounts
        WHEN 'approve_evaluations' THEN m.can_approve_evaluations
        WHEN 'manage_inventory' THEN m.can_manage_inventory
        WHEN 'manage_team' THEN m.can_manage_team
        WHEN 'register_sales' THEN m.can_register_sales
        WHEN 'cancel_sales' THEN m.can_cancel_sales
        WHEN 'register_payments' THEN m.can_register_payments
        WHEN 'reverse_payments' THEN m.can_reverse_payments
        WHEN 'approve_credit' THEN m.can_approve_credit
        WHEN 'renegotiate' THEN m.can_renegotiate
        WHEN 'view_contracts' THEN m.can_view_contracts
        WHEN 'attend_chats' THEN m.can_attend_chats
        WHEN 'use_ai' THEN m.can_use_ai
        ELSE false END))
  )
$$;

-- Quem pode redistribuir leads e ver quem está atendendo: proprietário ou gestão de equipe.
CREATE OR REPLACE FUNCTION public.can_redistribute_leads(_store_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.has_store_permission(_store_id, 'attend_chats') AND public.has_store_permission(_store_id, 'manage_team')
$$;
REVOKE ALL ON FUNCTION public.can_redistribute_leads(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_redistribute_leads(uuid) TO authenticated, service_role;

-- Conversa visível: atendimento na loja e (gestão, ou conversa sem responsável, ou do próprio Vendedor).
CREATE OR REPLACE FUNCTION public.can_see_conversation(_store_id uuid, _assigned_to uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.has_store_permission(_store_id, 'attend_chats')
     AND (public.my_store_role(_store_id) <> 'seller' OR _assigned_to IS NULL OR _assigned_to = auth.uid())
$$;
REVOKE ALL ON FUNCTION public.can_see_conversation(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_see_conversation(uuid, uuid) TO authenticated, service_role;

-- Cliente visível ao Vendedor: cadastrado por ele, de uma conversa que ele vê ou de uma negociação dele.
CREATE OR REPLACE FUNCTION public.seller_can_see_client(_store_id uuid, _client_id uuid, _created_by uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.has_store_permission(_store_id, 'attend_chats') AND (
    _created_by = auth.uid()
    OR EXISTS (SELECT 1 FROM conversations c WHERE c.store_id = _store_id AND c.client_id = _client_id
                AND (c.assigned_to IS NULL OR c.assigned_to = auth.uid()))
    OR EXISTS (SELECT 1 FROM opportunities o WHERE o.store_id = _store_id AND o.client_id = _client_id AND o.owner_id = auth.uid()))
$$;
REVOKE ALL ON FUNCTION public.seller_can_see_client(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seller_can_see_client(uuid, uuid, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.seller_can_see_opportunity(_store_id uuid, _opp_id uuid, _client_id uuid, _owner uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.has_store_permission(_store_id, 'attend_chats') AND (
    _owner = auth.uid()
    OR EXISTS (SELECT 1 FROM conversations c WHERE c.store_id = _store_id
                AND (c.opportunity_id = _opp_id OR c.client_id = _client_id)
                AND (c.assigned_to IS NULL OR c.assigned_to = auth.uid())))
$$;
REVOKE ALL ON FUNCTION public.seller_can_see_opportunity(uuid, uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seller_can_see_opportunity(uuid, uuid, uuid, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------- políticas
-- Conversas e mensagens (WhatsApp e Instagram).
DROP POLICY IF EXISTS "attendants read conversations" ON public.conversations;
DROP POLICY IF EXISTS "attendants update conversations" ON public.conversations;
CREATE POLICY "attendants read conversations" ON public.conversations FOR SELECT TO authenticated
  USING (public.can_see_conversation(store_id, assigned_to));
CREATE POLICY "attendants update conversations" ON public.conversations FOR UPDATE TO authenticated
  USING (public.can_see_conversation(store_id, assigned_to))
  WITH CHECK (public.can_see_conversation(store_id, assigned_to));

DROP POLICY IF EXISTS "attendants read messages" ON public.messages;
CREATE POLICY "attendants read messages" ON public.messages FOR SELECT TO authenticated
  USING (public.has_store_permission(store_id, 'attend_chats') AND EXISTS (
    SELECT 1 FROM public.conversations c WHERE c.id = messages.conversation_id AND public.can_see_conversation(c.store_id, c.assigned_to)));

DROP POLICY IF EXISTS "attendants read lead alerts" ON public.lead_reply_alerts;
CREATE POLICY "attendants read lead alerts" ON public.lead_reply_alerts FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = lead_reply_alerts.conversation_id
                  AND public.can_see_conversation(c.store_id, c.assigned_to)));

-- Conexões: o Vendedor precisa ver o número/conta conectados no Atendimento.
CREATE POLICY "attendants read wa connection" ON public.whatsapp_connections FOR SELECT TO authenticated
  USING (public.has_store_permission(store_id, 'attend_chats'));
CREATE POLICY "attendants read instagram connection" ON public.instagram_connections FOR SELECT TO authenticated
  USING (public.has_store_permission(store_id, 'attend_chats'));

-- CRM do atendimento para o Vendedor (as políticas de membros continuam valendo para os demais perfis).
CREATE POLICY "sellers read clients" ON public.clients FOR SELECT TO authenticated
  USING (public.my_store_role(store_id) = 'seller' AND public.seller_can_see_client(store_id, id, created_by));
CREATE POLICY "sellers create clients" ON public.clients FOR INSERT TO authenticated
  WITH CHECK (public.my_store_role(store_id) = 'seller' AND public.has_store_permission(store_id, 'attend_chats') AND created_by = auth.uid());
CREATE POLICY "sellers update clients" ON public.clients FOR UPDATE TO authenticated
  USING (public.my_store_role(store_id) = 'seller' AND public.seller_can_see_client(store_id, id, created_by))
  WITH CHECK (public.my_store_role(store_id) = 'seller' AND public.seller_can_see_client(store_id, id, created_by));

CREATE POLICY "sellers read opps" ON public.opportunities FOR SELECT TO authenticated
  USING (public.my_store_role(store_id) = 'seller' AND public.seller_can_see_opportunity(store_id, id, client_id, owner_id));
CREATE POLICY "sellers create opps" ON public.opportunities FOR INSERT TO authenticated
  WITH CHECK (public.my_store_role(store_id) = 'seller' AND owner_id = auth.uid()
              AND public.seller_can_see_client(store_id, client_id, NULL));
CREATE POLICY "sellers update own opps" ON public.opportunities FOR UPDATE TO authenticated
  USING (public.my_store_role(store_id) = 'seller' AND public.has_store_permission(store_id, 'attend_chats') AND owner_id = auth.uid())
  WITH CHECK (public.my_store_role(store_id) = 'seller' AND public.has_store_permission(store_id, 'attend_chats') AND owner_id = auth.uid());

CREATE POLICY "sellers read own tasks" ON public.crm_tasks FOR SELECT TO authenticated
  USING (public.my_store_role(store_id) = 'seller' AND public.has_store_permission(store_id, 'attend_chats')
         AND (assigned_to = auth.uid() OR created_by = auth.uid()));
CREATE POLICY "sellers create own tasks" ON public.crm_tasks FOR INSERT TO authenticated
  WITH CHECK (public.my_store_role(store_id) = 'seller' AND public.has_store_permission(store_id, 'attend_chats') AND assigned_to = auth.uid());
CREATE POLICY "sellers update own tasks" ON public.crm_tasks FOR UPDATE TO authenticated
  USING (public.my_store_role(store_id) = 'seller' AND public.has_store_permission(store_id, 'attend_chats') AND assigned_to = auth.uid())
  WITH CHECK (public.my_store_role(store_id) = 'seller' AND public.has_store_permission(store_id, 'attend_chats') AND assigned_to = auth.uid());

-- O próprio usuário lê as suas filiações (para o app avisar "acesso desativado").
CREATE POLICY "users read own memberships" ON public.store_members FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- Desativação só pela função set_member_active (registrada).
CREATE OR REPLACE FUNCTION public.store_members_active_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF (NEW.deactivated_at IS DISTINCT FROM OLD.deactivated_at OR NEW.deactivated_by IS DISTINCT FROM OLD.deactivated_by)
     AND coalesce(current_setting('mli.member_active', true), '') <> 'on' AND auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Use Desativar/Reativar acesso na aba Equipe.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER store_members_active_guard BEFORE UPDATE ON public.store_members
  FOR EACH ROW EXECUTE FUNCTION public.store_members_active_guard();

-- Vendedor só altera etapa, interesse, orçamento e anotações das próprias negociações.
CREATE OR REPLACE FUNCTION public.opportunities_seller_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND coalesce(current_setting('mli.opp_transfer', true), '') <> 'on'
     AND public.my_store_role(NEW.store_id) = 'seller'
     AND (NEW.client_id IS DISTINCT FROM OLD.client_id OR NEW.owner_id IS DISTINCT FROM OLD.owner_id OR NEW.sale_id IS DISTINCT FROM OLD.sale_id) THEN
    RAISE EXCEPTION 'O vendedor só altera etapa, interesse, orçamento e anotações da negociação.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER opportunities_seller_guard BEFORE UPDATE ON public.opportunities
  FOR EACH ROW EXECUTE FUNCTION public.opportunities_seller_guard();

-- ---------------------------------------------------------------- responsável pela conversa
CREATE TABLE public.conversation_assignments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  from_user uuid,
  to_user uuid,
  action text NOT NULL CHECK (action IN ('assumiu','redistribuiu','liberou','desativacao')),
  by_user uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversation_assignments_conv ON public.conversation_assignments (conversation_id, created_at);
GRANT SELECT ON public.conversation_assignments TO authenticated;
GRANT ALL ON public.conversation_assignments TO service_role;
ALTER TABLE public.conversation_assignments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read assignments of visible conversations" ON public.conversation_assignments FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = conversation_assignments.conversation_id
                  AND public.can_see_conversation(c.store_id, c.assigned_to)));

-- Responsável precisa ser membro ATIVO que atende (proprietário, Vendedor ou permissão de atendimento).
CREATE OR REPLACE FUNCTION public.conversation_links_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.client_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM clients WHERE id=NEW.client_id AND store_id=NEW.store_id) THEN RAISE EXCEPTION 'Cliente de outra loja.'; END IF;
  IF NEW.opportunity_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM opportunities WHERE id=NEW.opportunity_id AND store_id=NEW.store_id) THEN RAISE EXCEPTION 'Oportunidade de outra loja.'; END IF;
  IF NEW.assigned_to IS NOT NULL THEN
    -- Só valida quando o responsável muda (um membro desativado depois não trava outras edições).
    IF TG_OP = 'INSERT' OR NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN
      IF NOT EXISTS (SELECT 1 FROM store_members WHERE user_id=NEW.assigned_to AND store_id=NEW.store_id AND deactivated_at IS NULL
                      AND (role IN ('owner','seller') OR can_attend_chats)) THEN
        RAISE EXCEPTION 'Responsável sem permissão de atendimento.';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Troca de responsável: Vendedor só assume conversa livre para si (a linha travada pelo UPDATE garante
-- que, entre dois vendedores, só o primeiro consegue); redistribuir é da gestão. Carimba quem/quando.
CREATE OR REPLACE FUNCTION public.conversation_assign_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.assigned_to IS NOT DISTINCT FROM OLD.assigned_to THEN RETURN NEW; END IF;
  IF auth.uid() IS NOT NULL AND coalesce(current_setting('mli.assign_rpc', true), '') <> 'on'
     AND NOT public.can_redistribute_leads(NEW.store_id)
     AND NOT (OLD.assigned_to IS NULL AND NEW.assigned_to = auth.uid()) THEN
    IF OLD.assigned_to IS NOT NULL AND NEW.assigned_to = auth.uid() THEN
      RAISE EXCEPTION 'Esta conversa já foi assumida por outro vendedor.';
    END IF;
    RAISE EXCEPTION 'Somente o proprietário ou a gestão redistribuem conversas.';
  END IF;
  NEW.assigned_at := CASE WHEN NEW.assigned_to IS NULL THEN NULL ELSE now() END;
  NEW.assigned_by := auth.uid();
  RETURN NEW;
END $$;
CREATE TRIGGER conversation_assign_guard BEFORE UPDATE OF assigned_to ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.conversation_assign_guard();

-- Registra a troca e passa a negociação aberta da conversa para o novo responsável.
CREATE OR REPLACE FUNCTION public.conversation_assign_log() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.assigned_to IS NOT DISTINCT FROM OLD.assigned_to THEN RETURN NEW; END IF;
  INSERT INTO conversation_assignments (store_id, conversation_id, from_user, to_user, action, by_user)
  VALUES (NEW.store_id, NEW.id, OLD.assigned_to, NEW.assigned_to,
          coalesce(nullif(current_setting('mli.assign_action', true), ''),
                   CASE WHEN NEW.assigned_to IS NULL THEN 'liberou'
                        WHEN OLD.assigned_to IS NULL AND NEW.assigned_to = auth.uid() THEN 'assumiu'
                        ELSE 'redistribuiu' END),
          auth.uid());
  IF NEW.assigned_to IS NOT NULL AND NEW.opportunity_id IS NOT NULL THEN
    PERFORM set_config('mli.opp_transfer', 'on', true);
    UPDATE opportunities SET owner_id = NEW.assigned_to
     WHERE id = NEW.opportunity_id AND store_id = NEW.store_id AND stage NOT IN ('concluida','perdida') AND owner_id <> NEW.assigned_to;
    PERFORM set_config('mli.opp_transfer', '', true);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER conversation_assign_log AFTER UPDATE OF assigned_to ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.conversation_assign_log();

-- Assumir uma conversa sem responsável. Só o primeiro consegue; repetir a própria tomada é idempotente.
CREATE OR REPLACE FUNCTION public.conversation_claim(_conv uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c record; who text;
BEGIN
  SELECT id, store_id, assigned_to INTO c FROM conversations WHERE id = _conv FOR UPDATE;
  IF NOT FOUND OR NOT has_store_permission(c.store_id, 'attend_chats') THEN RAISE EXCEPTION 'Conversa não encontrada.'; END IF;
  IF c.assigned_to = auth.uid() THEN RETURN c.assigned_to; END IF;
  IF c.assigned_to IS NOT NULL THEN
    SELECT coalesce(email, 'outro vendedor') INTO who FROM store_members WHERE store_id = c.store_id AND user_id = c.assigned_to;
    RAISE EXCEPTION 'Esta conversa já foi assumida por %.', coalesce(who, 'outro vendedor');
  END IF;
  PERFORM set_config('mli.assign_rpc', 'on', true);
  PERFORM set_config('mli.assign_action', 'assumiu', true);
  UPDATE conversations SET assigned_to = auth.uid() WHERE id = _conv;
  PERFORM set_config('mli.assign_rpc', '', true);
  PERFORM set_config('mli.assign_action', '', true);
  RETURN auth.uid();
END $$;
REVOKE ALL ON FUNCTION public.conversation_claim(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conversation_claim(uuid) TO authenticated;

-- Redistribuir (ou liberar, com NULL): proprietário ou gestão de equipe.
CREATE OR REPLACE FUNCTION public.conversation_assign(_conv uuid, _user uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c record;
BEGIN
  SELECT id, store_id, assigned_to INTO c FROM conversations WHERE id = _conv FOR UPDATE;
  IF NOT FOUND OR NOT can_redistribute_leads(c.store_id) THEN RAISE EXCEPTION 'Somente o proprietário ou a gestão redistribuem conversas.'; END IF;
  IF c.assigned_to IS NOT DISTINCT FROM _user THEN RETURN _user; END IF;
  PERFORM set_config('mli.assign_rpc', 'on', true);
  PERFORM set_config('mli.assign_action', CASE WHEN _user IS NULL THEN 'liberou' ELSE 'redistribuiu' END, true);
  UPDATE conversations SET assigned_to = _user WHERE id = _conv;
  PERFORM set_config('mli.assign_rpc', '', true);
  PERFORM set_config('mli.assign_action', '', true);
  RETURN _user;
END $$;
REVOKE ALL ON FUNCTION public.conversation_assign(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conversation_assign(uuid, uuid) TO authenticated;

-- Clientes da loja com o mesmo WhatsApp da conversa (para vincular), sem expor o cadastro inteiro.
CREATE OR REPLACE FUNCTION public.conversation_client_matches(_conv uuid) RETURNS TABLE (id uuid, name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
#variable_conflict use_column
DECLARE c record;
BEGIN
  SELECT cv.store_id, cv.phone, cv.assigned_to, cv.channel INTO c FROM conversations cv WHERE cv.id = _conv;
  IF NOT FOUND OR c.channel <> 'whatsapp' OR NOT can_see_conversation(c.store_id, c.assigned_to) THEN RETURN; END IF;
  RETURN QUERY SELECT cl.id, cl.name FROM clients cl
    WHERE cl.store_id = c.store_id AND cl.whatsapp IS NOT NULL AND wa_phone_key(cl.whatsapp) = wa_phone_key(c.phone)
    ORDER BY cl.created_at LIMIT 10;
END $$;
REVOKE ALL ON FUNCTION public.conversation_client_matches(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conversation_client_matches(uuid) TO authenticated;

-- Desativar/reativar acesso sem apagar histórico. Desativar devolve as conversas da pessoa à fila.
CREATE OR REPLACE FUNCTION public.set_member_active(_member_id uuid, _active boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE m record;
BEGIN
  SELECT * INTO m FROM store_members WHERE id = _member_id FOR UPDATE;
  IF NOT FOUND OR NOT has_store_permission(m.store_id, 'manage_team') THEN RAISE EXCEPTION 'Sem permissão para gerenciar a equipe.'; END IF;
  IF m.role = 'owner' THEN RAISE EXCEPTION 'Proprietários não são desativados; use Retirar perfil de proprietário ou Remover sócio.'; END IF;
  IF m.user_id = auth.uid() THEN RAISE EXCEPTION 'Você não pode desativar o próprio acesso.'; END IF;
  IF _active = (m.deactivated_at IS NULL) THEN RETURN; END IF;
  PERFORM set_config('mli.member_active', 'on', true);
  UPDATE store_members SET deactivated_at = CASE WHEN _active THEN NULL ELSE now() END,
                           deactivated_by = CASE WHEN _active THEN NULL ELSE auth.uid() END
   WHERE id = _member_id;
  PERFORM set_config('mli.member_active', '', true);
  IF NOT _active THEN
    PERFORM set_config('mli.assign_rpc', 'on', true);
    PERFORM set_config('mli.assign_action', 'desativacao', true);
    UPDATE conversations SET assigned_to = NULL WHERE store_id = m.store_id AND assigned_to = m.user_id;
    PERFORM set_config('mli.assign_rpc', '', true);
    PERFORM set_config('mli.assign_action', '', true);
  END IF;
  INSERT INTO audit_log (store_id, actor, action, entity, entity_id)
  VALUES (m.store_id, auth.uid(), CASE WHEN _active THEN 'member_reactivated' ELSE 'member_deactivated' END, 'store_members', m.id);
END $$;
REVOKE ALL ON FUNCTION public.set_member_active(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_member_active(uuid, boolean) TO authenticated;

-- ---------------------------------------------------------------- fila "Sem resposta" com responsável
-- Mesma regra do alerta (lead_pending_since), só esperas atuais (24 h, 0045) e só conversas visíveis
-- ao usuário: o Vendedor vê as dele e as sem responsável; a gestão vê todas, com o responsável.
DROP FUNCTION IF EXISTS public.lead_pending_conversations(uuid);
CREATE FUNCTION public.lead_pending_conversations(_store uuid)
RETURNS TABLE (conv_id uuid, client_name text, phone text, waiting_since timestamptz,
               last_inbound_preview text, last_inbound_at timestamptz, assigned_to uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
#variable_conflict use_column
BEGIN
  IF NOT has_store_permission(_store, 'attend_chats') THEN RETURN; END IF;
  RETURN QUERY
  SELECT cv.id, lead_registered_name(cl.name), cv.phone, p.ps, li.preview, li.at, cv.assigned_to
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
   WHERE cv.store_id = _store AND cv.channel = 'whatsapp'
     AND can_see_conversation(cv.store_id, cv.assigned_to)
     AND cv.last_inbound_at >= now() - interval '24 hours'
     AND p.ps >= now() - interval '24 hours'
   ORDER BY p.ps, cv.id;
END $$;
REVOKE ALL ON FUNCTION public.lead_pending_conversations(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lead_pending_conversations(uuid) TO authenticated, service_role;
