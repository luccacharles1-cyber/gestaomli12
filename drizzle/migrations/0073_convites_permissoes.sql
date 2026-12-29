-- Convites: quem não é proprietário só convida com permissões que ele mesmo tem (mesma regra do
-- store_members_client_guard da 0064). Antes, um gerente com "gerenciar equipe" criava convite com custos/financeiro
-- (pela RPC ou gravando direto em store_invites) e a conta que aceitava ganhava o que ele não tinha.
--   * create_store_invite / resend_store_invite recusam permissões que o autor não tem;
--   * convites de sócio (role owner) só são reenviados/revogados por proprietário, como a antiga política exigia;
--   * accept_invite confere, no aceite, se quem convidou ainda pode conceder aquelas permissões (vale para convites
--     antigos ou criados por alguém que perdeu a permissão);
--   * store_invites fica só leitura pela API: escrita apenas pelas RPCs (AGENTS.md).

-- Verdadeiro se _actor (membro ativo da loja) pode conceder todas as flags can_* verdadeiras de _flags.
CREATE OR REPLACE FUNCTION public.invite_flags_allowed(_store_id uuid, _actor uuid, _flags jsonb)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $func$
DECLARE me jsonb; k text;
BEGIN
  IF _actor IS NULL THEN RETURN false; END IF;
  SELECT to_jsonb(m) INTO me FROM store_members m
   WHERE m.store_id = _store_id AND m.user_id = _actor AND m.deactivated_at IS NULL;
  IF me IS NULL THEN RETURN false; END IF;
  IF me->>'role' = 'owner' THEN RETURN true; END IF;
  IF coalesce((me->>'can_manage_team')::boolean, false) IS NOT TRUE THEN RETURN false; END IF;
  FOR k IN SELECT key FROM jsonb_each(_flags) WHERE key LIKE 'can\_%' AND value = 'true'::jsonb LOOP
    IF coalesce((me->>k)::boolean, false) IS NOT TRUE THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END $func$;
REVOKE EXECUTE ON FUNCTION public.invite_flags_allowed(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_store_invite(_store_id uuid, _email text, _role store_role, _perms jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $func$
DECLARE _email_n text; r store_invites; _token text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Não autenticado.'; END IF;
  _email_n := lower(trim(_email));
  IF _email_n !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN RAISE EXCEPTION 'E-mail inválido.'; END IF;
  IF NOT public.has_store_permission(_store_id, 'manage_team') THEN RAISE EXCEPTION 'Sem permissão para gerenciar equipe.'; END IF;
  IF _role = 'owner' AND NOT public.is_store_owner(_store_id) THEN RAISE EXCEPTION 'Somente proprietários convidam sócios.'; END IF;
  IF EXISTS (SELECT 1 FROM store_members WHERE store_id = _store_id AND lower(email) = _email_n) THEN
    RAISE EXCEPTION 'Este e-mail já é membro da loja.';
  END IF;
  IF EXISTS (SELECT 1 FROM store_invites WHERE store_id = _store_id AND lower(email) = _email_n AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()) THEN
    RAISE EXCEPTION 'Já existe um convite pendente para este e-mail.';
  END IF;
  _token := encode(extensions.gen_random_bytes(24), 'hex');
  INSERT INTO store_invites(store_id, email, role, token, expires_at,
    can_view_costs, can_view_finance, can_give_discounts, can_approve_evaluations, can_manage_inventory, can_manage_team,
    can_register_sales, can_cancel_sales, can_register_payments, can_reverse_payments, can_approve_credit, can_renegotiate, can_view_contracts)
  VALUES (_store_id, _email_n, _role, _token, now() + interval '7 days',
    coalesce((_perms->>'can_view_costs')::boolean, false), coalesce((_perms->>'can_view_finance')::boolean, false),
    coalesce((_perms->>'can_give_discounts')::boolean, false), coalesce((_perms->>'can_approve_evaluations')::boolean, false),
    coalesce((_perms->>'can_manage_inventory')::boolean, false), coalesce((_perms->>'can_manage_team')::boolean, false),
    coalesce((_perms->>'can_register_sales')::boolean, true), coalesce((_perms->>'can_cancel_sales')::boolean, false),
    coalesce((_perms->>'can_register_payments')::boolean, false), coalesce((_perms->>'can_reverse_payments')::boolean, false),
    coalesce((_perms->>'can_approve_credit')::boolean, false), coalesce((_perms->>'can_renegotiate')::boolean, false),
    coalesce((_perms->>'can_view_contracts')::boolean, false))
  ON CONFLICT (store_id, email) DO UPDATE SET
    role = EXCLUDED.role, token = EXCLUDED.token, expires_at = EXCLUDED.expires_at,
    accepted_at = NULL, revoked_at = NULL, send_count = 0, last_sent_at = NULL, invited_by = auth.uid(),
    can_view_costs = EXCLUDED.can_view_costs, can_view_finance = EXCLUDED.can_view_finance,
    can_give_discounts = EXCLUDED.can_give_discounts, can_approve_evaluations = EXCLUDED.can_approve_evaluations,
    can_manage_inventory = EXCLUDED.can_manage_inventory, can_manage_team = EXCLUDED.can_manage_team,
    can_register_sales = EXCLUDED.can_register_sales, can_cancel_sales = EXCLUDED.can_cancel_sales,
    can_register_payments = EXCLUDED.can_register_payments, can_reverse_payments = EXCLUDED.can_reverse_payments,
    can_approve_credit = EXCLUDED.can_approve_credit, can_renegotiate = EXCLUDED.can_renegotiate,
    can_view_contracts = EXCLUDED.can_view_contracts
  RETURNING * INTO r;
  -- Conferido sobre a linha gravada (mesmos padrões de permissão); a exceção desfaz a gravação.
  IF NOT public.invite_flags_allowed(_store_id, auth.uid(), to_jsonb(r)) THEN
    RAISE EXCEPTION 'Você só pode convidar com permissões que você também tem.';
  END IF;
  RETURN jsonb_build_object('id', r.id, 'token', _token);
END $func$;

CREATE OR REPLACE FUNCTION public.resend_store_invite(_invite_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $func$
DECLARE r store_invites;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Não autenticado.'; END IF;
  SELECT * INTO r FROM store_invites WHERE id = _invite_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Convite não encontrado.'; END IF;
  IF NOT public.has_store_permission(r.store_id, 'manage_team') THEN RAISE EXCEPTION 'Sem permissão para gerenciar equipe.'; END IF;
  IF r.role = 'owner' AND NOT public.is_store_owner(r.store_id) THEN RAISE EXCEPTION 'Somente proprietários gerenciam convites de sócios.'; END IF;
  IF NOT public.invite_flags_allowed(r.store_id, auth.uid(), to_jsonb(r)) THEN
    RAISE EXCEPTION 'Este convite tem permissões que você não tem. Peça ao proprietário para renová-lo.';
  END IF;
  IF r.accepted_at IS NOT NULL THEN RAISE EXCEPTION 'Convite já aceito.'; END IF;
  IF r.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'Convite revogado. Crie um novo convite.'; END IF;
  IF r.last_sent_at IS NOT NULL AND r.last_sent_at > now() - interval '60 seconds' THEN
    RAISE EXCEPTION 'Aguarde um minuto antes de reenviar.';
  END IF;
  IF r.send_count >= 10 THEN RAISE EXCEPTION 'Limite de reenvios atingido. Revogue e crie um novo convite.'; END IF;
  UPDATE store_invites SET send_count = send_count + 1, last_sent_at = now(), expires_at = now() + interval '7 days'
  WHERE id = _invite_id;
  RETURN jsonb_build_object('token', r.token);
END $func$;

CREATE OR REPLACE FUNCTION public.revoke_store_invite(_invite_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $func$
DECLARE r record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Não autenticado.'; END IF;
  SELECT * INTO r FROM store_invites WHERE id = _invite_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Convite não encontrado.'; END IF;
  IF NOT public.has_store_permission(r.store_id, 'manage_team') THEN RAISE EXCEPTION 'Sem permissão para gerenciar equipe.'; END IF;
  IF r.role = 'owner' AND NOT public.is_store_owner(r.store_id) THEN RAISE EXCEPTION 'Somente proprietários gerenciam convites de sócios.'; END IF;
  UPDATE store_invites SET revoked_at = now() WHERE id = _invite_id AND accepted_at IS NULL AND revoked_at IS NULL;
END $func$;

CREATE OR REPLACE FUNCTION public.accept_invite(_token text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $func$
DECLARE r store_invites; _email text; _o boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Não autenticado.'; END IF;
  SELECT lower(email) INTO _email FROM auth.users WHERE id = auth.uid() AND email_confirmed_at IS NOT NULL;
  IF _email IS NULL THEN RAISE EXCEPTION 'Confirme o e-mail da sua conta antes de aceitar o convite.'; END IF;
  SELECT * INTO r FROM store_invites WHERE token = _token FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Convite inválido.'; END IF;
  IF lower(r.email) <> _email THEN RAISE EXCEPTION 'Este convite foi criado para outro e-mail.'; END IF;
  IF r.accepted_at IS NOT NULL THEN RAISE EXCEPTION 'Este convite já foi utilizado.'; END IF;
  IF r.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'Este convite foi revogado.'; END IF;
  IF r.expires_at IS NOT NULL AND r.expires_at < now() THEN RAISE EXCEPTION 'Convite vencido. Peça um novo ao responsável.'; END IF;
  IF EXISTS (SELECT 1 FROM store_members WHERE store_id = r.store_id AND user_id = auth.uid()) THEN
    UPDATE store_invites SET accepted_at = now() WHERE id = r.id;
    RETURN r.store_id;
  END IF;
  _o := r.role = 'owner';
  -- Quem convidou precisa, agora, poder conceder o que o convite dá (sócio: só um proprietário ativo).
  IF (_o AND NOT EXISTS (SELECT 1 FROM store_members WHERE store_id = r.store_id AND user_id = r.invited_by
                         AND role = 'owner' AND deactivated_at IS NULL))
     OR (NOT _o AND NOT public.invite_flags_allowed(r.store_id, r.invited_by, to_jsonb(r))) THEN
    RAISE EXCEPTION 'Este convite não é mais válido. Peça um novo ao responsável.';
  END IF;
  -- o convite pendente já ocupa uma vaga: libera antes da checagem de limite no insert do membro
  UPDATE store_invites SET accepted_at = now() WHERE id = r.id;
  INSERT INTO store_members(store_id, user_id, email, role, can_view_costs, can_view_finance, can_give_discounts, can_approve_evaluations, can_manage_inventory, can_manage_team,
    can_register_sales, can_cancel_sales, can_register_payments, can_reverse_payments, can_approve_credit, can_renegotiate, can_view_contracts)
  VALUES (r.store_id, auth.uid(), _email, r.role, _o OR r.can_view_costs, _o OR r.can_view_finance, _o OR r.can_give_discounts, _o OR r.can_approve_evaluations, _o OR r.can_manage_inventory, _o OR r.can_manage_team,
    _o OR r.can_register_sales, _o OR r.can_cancel_sales, _o OR r.can_register_payments, _o OR r.can_reverse_payments, _o OR r.can_approve_credit, _o OR r.can_renegotiate, _o OR r.can_view_contracts);
  IF _o THEN
    INSERT INTO admin_audit(store_id, actor, action, after) VALUES (r.store_id, auth.uid(), 'owner_accepted', jsonb_build_object('email', _email));
  END IF;
  RETURN r.store_id;
END $func$;

-- Escrita só pelas RPCs acima (SECURITY DEFINER); pela API o convite é só leitura para quem gerencia a equipe.
DROP POLICY IF EXISTS "team managers manage invites" ON public.store_invites;
DROP POLICY IF EXISTS "team managers read invites" ON public.store_invites;
CREATE POLICY "team managers read invites" ON public.store_invites FOR SELECT TO authenticated
  USING (public.has_store_permission(store_id, 'manage_team') AND (role <> 'owner' OR public.is_store_owner(store_id)));
REVOKE INSERT, UPDATE, DELETE ON public.store_invites FROM anon, authenticated;
