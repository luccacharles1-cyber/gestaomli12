-- Administração → Usuários: editar (e-mail e perfil em cada loja) e excluir contas.
--   * Só o administrador principal (require_super_admin), com motivo, tudo em admin_audit. Nunca a própria conta nem quem
--     tem papel de plataforma (retire o papel antes): trocar o e-mail de um administrador daria o acesso dele a outra pessoa.
--   * Excluir apaga a conta de login e os vínculos dela com lojas. Vendas, clientes, estoque e financeiro são da loja e ficam.
--   * Loja que ficaria sem proprietário: a exclusão só segue com confirmação explícita, e a loja fica suspensa, com os dados.

-- Troca de perfil: a regra (trava a loja, nunca zero proprietários, auditoria) passa a ser uma só para a equipe e o administrador.
CREATE FUNCTION public.set_member_role_core(_member_id uuid, _role store_role, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE m store_members; _owners integer; _o boolean := _role = 'owner'; _was text;
BEGIN
  SELECT * INTO m FROM store_members WHERE id = _member_id;
  IF NOT FOUND OR m.role = _role THEN RETURN; END IF;
  PERFORM 1 FROM stores WHERE id = m.store_id FOR UPDATE; -- serialize owner changes per store
  SELECT * INTO m FROM store_members WHERE id = _member_id;
  _was := m.role::text;
  IF m.role = 'owner' THEN
    SELECT count(*) INTO _owners FROM store_members WHERE store_id = m.store_id AND role = 'owner';
    IF _owners <= 1 THEN RAISE EXCEPTION 'A loja precisa manter pelo menos um proprietário.'; END IF;
  END IF;
  UPDATE store_members SET role = _role,
    can_view_costs = can_view_costs OR _o, can_view_finance = can_view_finance OR _o, can_give_discounts = can_give_discounts OR _o,
    can_approve_evaluations = can_approve_evaluations OR _o, can_manage_inventory = can_manage_inventory OR _o, can_manage_team = can_manage_team OR _o,
    can_register_sales = can_register_sales OR _o, can_cancel_sales = can_cancel_sales OR _o, can_register_payments = can_register_payments OR _o,
    can_reverse_payments = can_reverse_payments OR _o, can_approve_credit = can_approve_credit OR _o, can_renegotiate = can_renegotiate OR _o,
    can_view_contracts = can_view_contracts OR _o
  WHERE id = _member_id;
  INSERT INTO admin_audit(store_id, actor, action, reason, before, after)
  VALUES (m.store_id, auth.uid(),
    CASE WHEN _o THEN 'owner_granted' WHEN _was = 'owner' THEN 'owner_revoked' ELSE 'role_changed' END,
    nullif(trim(_reason),''),
    jsonb_build_object('email', m.email, 'role', _was), jsonb_build_object('email', m.email, 'role', _role));
END $$;
REVOKE ALL ON FUNCTION public.set_member_role_core(uuid, store_role, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.set_member_role(_member_id uuid, _role store_role, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE m store_members;
BEGIN
  SELECT * INTO m FROM store_members WHERE id = _member_id;
  IF NOT FOUND OR NOT public.is_store_owner(m.store_id) THEN RAISE EXCEPTION 'Somente proprietário altera o perfil de proprietário.'; END IF;
  PERFORM public.set_member_role_core(_member_id, _role, _reason);
END $$;

-- Confere quem pede, o motivo e o alvo; devolve a conta travada. Uso interno.
CREATE FUNCTION public.admin_target_user(_user_id uuid, _reason text) RETURNS auth.users
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE u auth.users;
BEGIN
  PERFORM public.require_super_admin();
  IF length(btrim(coalesce(_reason, ''))) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Informe o motivo (5 a 500 caracteres).'; END IF;
  IF _user_id = auth.uid() THEN RAISE EXCEPTION 'Você não pode editar nem excluir a sua própria conta por aqui.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform_roles', 0)); -- ninguém vira administrador no meio da operação
  SELECT * INTO u FROM auth.users WHERE id = _user_id FOR UPDATE;
  IF NOT FOUND OR u.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Usuário não encontrado.'; END IF;
  IF EXISTS (SELECT 1 FROM user_roles WHERE user_id = _user_id) THEN
    RAISE EXCEPTION 'Retire o papel de plataforma antes de editar ou excluir este usuário.'; END IF;
  RETURN u;
END $$;
REVOKE ALL ON FUNCTION public.admin_target_user(uuid, text) FROM PUBLIC, anon, authenticated;

-- _email NULL = não muda. _roles = {"<store_id>": "owner|manager|seller"}, só lojas em que a pessoa já está.
CREATE FUNCTION public.admin_update_user(_user_id uuid, _email text, _roles jsonb, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE u auth.users; _new text := lower(btrim(coalesce(_email, ''))); _r text := btrim(coalesce(_reason, '')); k text; v text; _member uuid;
BEGIN
  u := public.admin_target_user(_user_id, _reason);
  IF jsonb_typeof(coalesce(_roles, '{}')) <> 'object' THEN RAISE EXCEPTION 'Perfis inválidos.'; END IF;
  IF _new <> '' AND _new <> lower(coalesce(u.email, '')) THEN
    IF length(_new) > 255 OR _new !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN RAISE EXCEPTION 'E-mail inválido.'; END IF;
    IF EXISTS (SELECT 1 FROM auth.users WHERE lower(email) = _new AND id <> _user_id)
       OR EXISTS (SELECT 1 FROM auth.identities WHERE lower(identity_data->>'email') = _new AND user_id <> _user_id) THEN
      RAISE EXCEPTION 'Já existe uma conta com este e-mail.'; END IF;
    -- Links de recuperação ou troca enviados ao e-mail antigo deixam de valer.
    UPDATE auth.users SET email = _new, email_change = '', email_change_token_new = '', email_change_token_current = '',
      email_change_confirm_status = 0, recovery_token = '', confirmation_token = '', updated_at = now() WHERE id = _user_id;
    DELETE FROM auth.one_time_tokens WHERE user_id = _user_id;
    UPDATE auth.identities SET identity_data = identity_data || jsonb_build_object('email', _new), updated_at = now()
     WHERE user_id = _user_id AND provider = 'email';
    UPDATE store_members SET email = _new WHERE user_id = _user_id;
    INSERT INTO admin_audit (actor, action, reason, before, after)
    VALUES (auth.uid(), 'user_email_changed', _r, jsonb_build_object('user_id', _user_id, 'email', u.email),
      jsonb_build_object('user_id', _user_id, 'email', _new));
  END IF;
  FOR k, v IN SELECT * FROM jsonb_each_text(coalesce(_roles, '{}')) LOOP
    IF v IS NULL OR v NOT IN ('owner', 'manager', 'seller') THEN RAISE EXCEPTION 'Perfil inválido.'; END IF;
    SELECT id INTO _member FROM store_members WHERE user_id = _user_id AND store_id::text = k;
    IF _member IS NULL THEN RAISE EXCEPTION 'O usuário não faz parte desta loja.'; END IF;
    PERFORM public.set_member_role_core(_member, v::store_role, _r);
  END LOOP;
END $$;

-- _suspend_stores = true confirma que as lojas que ficariam sem proprietário serão suspensas (dados mantidos).
CREATE FUNCTION public.admin_delete_user(_user_id uuid, _suspend_stores boolean, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE u auth.users; _r text := btrim(coalesce(_reason, '')); s record; _stores jsonb;
BEGIN
  u := public.admin_target_user(_user_id, _reason);
  SELECT coalesce(jsonb_agg(jsonb_build_object('store_id', st.id, 'name', st.name, 'role', m.role) ORDER BY st.name), '[]')
    INTO _stores FROM store_members m JOIN stores st ON st.id = m.store_id WHERE m.user_id = _user_id;
  FOR s IN SELECT st.id, st.name FROM stores st
           WHERE EXISTS (SELECT 1 FROM store_members m WHERE m.store_id = st.id AND m.user_id = _user_id AND m.role = 'owner')
           ORDER BY st.id FOR UPDATE LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM store_members WHERE store_id = s.id AND role = 'owner' AND user_id <> _user_id);
    IF EXISTS (SELECT 1 FROM mdm_subscriptions WHERE store_id = s.id AND status IN ('aguardando_ativacao', 'ativa', 'cancelamento_solicitado')) THEN
      RAISE EXCEPTION 'A loja % tem contrato de MDM pago ou ativo. Encerre o contrato antes de excluir o proprietário.', s.name; END IF;
    IF _suspend_stores IS NOT TRUE THEN
      RAISE EXCEPTION 'A loja % ficaria sem proprietário. Confirme a suspensão da loja ou defina outro proprietário antes.', s.name; END IF;
    INSERT INTO store_subscriptions (store_id) VALUES (s.id) ON CONFLICT (store_id) DO NOTHING;
    IF EXISTS (SELECT 1 FROM store_subscriptions WHERE store_id = s.id AND access_status <> 'suspended') THEN
      PERFORM public.admin_set_access_core(s.id, 'suspend', NULL, 'Proprietário excluído: ' || _r);
    END IF;
  END LOOP;
  -- Libera as conversas, como ao desativar um membro.
  PERFORM set_config('mli.assign_rpc', 'on', true);
  PERFORM set_config('mli.assign_action', 'desativacao', true);
  UPDATE conversations SET assigned_to = NULL WHERE assigned_to = _user_id;
  PERFORM set_config('mli.assign_rpc', '', true);
  PERFORM set_config('mli.assign_action', '', true);
  DELETE FROM store_members WHERE user_id = _user_id;
  DELETE FROM auth.users WHERE id = _user_id; -- logins, identidades e avisos do aparelho saem em cascata
  INSERT INTO admin_audit (actor, action, reason, before)
  VALUES (auth.uid(), 'user_deleted', _r, jsonb_build_object('user_id', _user_id, 'email', u.email, 'stores', _stores));
END $$;

-- A lista passa a dizer em quais lojas a pessoa é a única proprietária (a tela avisa antes de excluir).
CREATE OR REPLACE FUNCTION public.admin_users() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin();
  RETURN coalesce((SELECT jsonb_agg(x ORDER BY x->>'created_at' DESC) FROM (
    SELECT jsonb_build_object(
      'id', u.id, 'email', u.email, 'email_confirmed', u.email_confirmed_at IS NOT NULL,
      'created_at', u.created_at, 'last_sign_in_at', u.last_sign_in_at,
      'blocked', u.banned_until IS NOT NULL AND u.banned_until > now(),
      'roles', (SELECT coalesce(jsonb_agg(r.role::text ORDER BY r.role::text), '[]') FROM user_roles r WHERE r.user_id = u.id),
      'stores', (SELECT coalesce(jsonb_agg(jsonb_build_object('store_id', s.id, 'name', s.name, 'role', m.role,
                   'sole_owner', m.role = 'owner' AND NOT EXISTS (SELECT 1 FROM store_members o
                     WHERE o.store_id = m.store_id AND o.role = 'owner' AND o.user_id <> m.user_id)) ORDER BY s.name), '[]')
                 FROM store_members m JOIN stores s ON s.id = m.store_id WHERE m.user_id = u.id)
    ) AS x FROM auth.users u WHERE u.deleted_at IS NULL LIMIT 5000) q), '[]');
END $$;

REVOKE ALL ON FUNCTION public.admin_update_user(uuid, text, jsonb, text), public.admin_delete_user(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_user(uuid, text, jsonb, text), public.admin_delete_user(uuid, boolean, text) TO authenticated;
