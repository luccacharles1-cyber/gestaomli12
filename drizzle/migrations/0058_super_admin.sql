-- Administrador principal (super_admin) da plataforma, reaproveitando user_roles / has_role / require_platform_admin.
--   * O papel fica em public.user_roles (por ID permanente do auth), sem políticas de escrita: ninguém se atribui
--     papel pelo navegador. A concessão inicial é feita por SQL de backend, fora do repositório (nenhum e-mail no código).
--   * Todas as checagens são no banco: e-mail confirmado, conta não bloqueada nem apagada. Nada depende de e-mail
--     comparado no frontend, localStorage ou metadados editáveis.
--   * Administrar dados de uma loja exige contexto explícito (loja + motivo, 30 min) e cada acesso vai para admin_audit.
--   * Toda mudança de papel, bloqueio de usuário e configuração global fica em admin_audit.

ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'super_admin';

-- ===== Quem é administrador (sempre no servidor) =====
-- Compara role::text para funcionar na mesma transação que cria o valor 'super_admin' do enum.
CREATE OR REPLACE FUNCTION public.platform_role_ok(_role text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  RETURN auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.user_roles r JOIN auth.users u ON u.id = r.user_id
    WHERE r.user_id = auth.uid()
      AND r.role::text = ANY (CASE WHEN _role = 'admin' THEN ARRAY['admin', 'super_admin'] ELSE ARRAY[_role] END)
      AND u.email_confirmed_at IS NOT NULL AND u.deleted_at IS NULL
      AND (u.banned_until IS NULL OR u.banned_until <= now()));
END $$;
REVOKE ALL ON FUNCTION public.platform_role_ok(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.is_platform_admin() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN RETURN public.platform_role_ok('admin'); END $$;

CREATE OR REPLACE FUNCTION public.is_super_admin() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN RETURN public.platform_role_ok('super_admin'); END $$;

CREATE OR REPLACE FUNCTION public.require_platform_admin() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Acesso restrito ao administrador da plataforma.'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.require_super_admin() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.is_super_admin() THEN RAISE EXCEPTION 'Acesso restrito ao administrador principal da plataforma.'; END IF;
END $$;

-- Só para a tela decidir o que mostrar; cada operação confere de novo no banco.
CREATE OR REPLACE FUNCTION public.platform_admin_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  RETURN jsonb_build_object('admin', public.is_platform_admin(), 'super_admin', public.is_super_admin());
END $$;

-- ===== Papéis: sem escrita pelo cliente, com auditoria e pelo menos um administrador principal =====
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.user_roles FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.admin_audit FROM anon, authenticated;
REVOKE TRUNCATE, TRIGGER, REFERENCES ON public.plans FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.user_roles_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _target uuid := coalesce(NEW.user_id, OLD.user_id); _email text;
BEGIN
  SELECT email INTO _email FROM auth.users WHERE id = _target;
  INSERT INTO admin_audit (actor, action, reason, before, after)
  VALUES (auth.uid(),
    CASE TG_OP WHEN 'INSERT' THEN 'platform_role_granted' WHEN 'DELETE' THEN 'platform_role_revoked' ELSE 'platform_role_changed' END,
    nullif(current_setting('app.admin_reason', true), ''),
    CASE WHEN TG_OP <> 'INSERT' THEN jsonb_build_object('user_id', OLD.user_id, 'email', _email, 'role', OLD.role::text) END,
    CASE WHEN TG_OP <> 'DELETE' THEN jsonb_build_object('user_id', NEW.user_id, 'email', _email, 'role', NEW.role::text) END);
  RETURN coalesce(NEW, OLD);
END $$;
DROP TRIGGER IF EXISTS user_roles_audit ON public.user_roles;
CREATE TRIGGER user_roles_audit AFTER INSERT OR UPDATE OR DELETE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.user_roles_audit();

CREATE OR REPLACE FUNCTION public.user_roles_keep_super_admin() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF OLD.role::text = 'super_admin'
     AND (TG_OP = 'DELETE' OR NEW.role::text <> 'super_admin' OR NEW.user_id <> OLD.user_id)
     AND NOT EXISTS (SELECT 1 FROM user_roles WHERE role::text = 'super_admin' AND id <> OLD.id) THEN
    RAISE EXCEPTION 'A plataforma precisa manter pelo menos um administrador principal.';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
DROP TRIGGER IF EXISTS user_roles_keep_super_admin ON public.user_roles;
CREATE TRIGGER user_roles_keep_super_admin BEFORE UPDATE OR DELETE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.user_roles_keep_super_admin();

-- ===== Contexto explícito da loja administrada =====
CREATE TABLE IF NOT EXISTS public.admin_store_contexts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor uuid NOT NULL,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 500),
  opened_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  closed_at timestamptz
);
CREATE INDEX IF NOT EXISTS admin_store_contexts_actor ON public.admin_store_contexts (actor, store_id, expires_at DESC);
ALTER TABLE public.admin_store_contexts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_store_contexts FROM anon, authenticated;
GRANT ALL ON public.admin_store_contexts TO service_role;

-- Abre o contexto (fecha o anterior: uma loja por vez) e registra o acesso com o motivo.
CREATE OR REPLACE FUNCTION public.admin_open_store_context(_store_id uuid, _reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _name text; c admin_store_contexts; _r text := btrim(coalesce(_reason, ''));
BEGIN
  PERFORM public.require_platform_admin();
  SELECT name INTO _name FROM stores WHERE id = _store_id;
  IF _name IS NULL THEN RAISE EXCEPTION 'Loja não encontrada.'; END IF;
  IF length(_r) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Informe o motivo do acesso (5 a 500 caracteres).'; END IF;
  WITH closed AS (
    UPDATE admin_store_contexts SET closed_at = now()
    WHERE actor = auth.uid() AND closed_at IS NULL AND expires_at > now() RETURNING store_id)
  INSERT INTO admin_audit (store_id, actor, action) SELECT store_id, auth.uid(), 'store_context_closed' FROM closed;
  INSERT INTO admin_store_contexts (actor, store_id, reason, expires_at)
  VALUES (auth.uid(), _store_id, _r, now() + interval '30 minutes') RETURNING * INTO c;
  INSERT INTO admin_audit (store_id, actor, action, reason, after)
  VALUES (_store_id, auth.uid(), 'store_context_opened', _r, jsonb_build_object('expires_at', c.expires_at));
  RETURN jsonb_build_object('id', c.id, 'store_id', _store_id, 'store_name', _name, 'expires_at', c.expires_at);
END $$;

CREATE OR REPLACE FUNCTION public.admin_close_store_context() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin();
  WITH closed AS (
    UPDATE admin_store_contexts SET closed_at = now()
    WHERE actor = auth.uid() AND closed_at IS NULL AND expires_at > now() RETURNING store_id)
  INSERT INTO admin_audit (store_id, actor, action) SELECT store_id, auth.uid(), 'store_context_closed' FROM closed;
END $$;

CREATE OR REPLACE FUNCTION public.admin_store_context_ok(_store_id uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  RETURN public.is_platform_admin() AND EXISTS (
    SELECT 1 FROM admin_store_contexts
    WHERE actor = auth.uid() AND store_id = _store_id AND closed_at IS NULL AND expires_at > now());
END $$;

CREATE OR REPLACE FUNCTION public.admin_require_store_context(_store_id uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF _store_id IS NULL OR NOT public.admin_store_context_ok(_store_id) THEN
    RAISE EXCEPTION 'Selecione a loja e informe o motivo do acesso antes de administrar os dados dela.';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.admin_require_store_context(uuid) FROM PUBLIC, anon, authenticated;

-- ===== As funções que mexem nos dados de uma loja passam a exigir o contexto =====
-- A original vira <nome>_core (só o banco chama); a nova, com a mesma assinatura, confere e delega.
ALTER FUNCTION public.admin_store_detail(uuid) RENAME TO admin_store_detail_core;
ALTER FUNCTION public.admin_set_access(uuid, text, timestamptz, text) RENAME TO admin_set_access_core;
ALTER FUNCTION public.admin_assign_plan(uuid, uuid, text) RENAME TO admin_assign_plan_core;
ALTER FUNCTION public.mdm_admin_action(uuid, text, jsonb, text) RENAME TO mdm_admin_action_core;
ALTER FUNCTION public.mdm_admin_billing(uuid, text, jsonb, text) RENAME TO mdm_admin_billing_core;
ALTER FUNCTION public.mdm_admin_phone_status(uuid, text, jsonb, text) RENAME TO mdm_admin_phone_status_core;
ALTER FUNCTION public.mdm_admin_phones(uuid) RENAME TO mdm_admin_phones_core;
ALTER FUNCTION public.mdm_admin_resolve_request(uuid, boolean, text) RENAME TO mdm_admin_resolve_request_core;
REVOKE ALL ON FUNCTION public.admin_store_detail_core(uuid), public.admin_set_access_core(uuid, text, timestamptz, text),
  public.admin_assign_plan_core(uuid, uuid, text), public.mdm_admin_action_core(uuid, text, jsonb, text),
  public.mdm_admin_billing_core(uuid, text, jsonb, text), public.mdm_admin_phone_status_core(uuid, text, jsonb, text),
  public.mdm_admin_phones_core(uuid), public.mdm_admin_resolve_request_core(uuid, boolean, text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.admin_store_detail(_store_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin(); PERFORM public.admin_require_store_context(_store_id);
  RETURN public.admin_store_detail_core(_store_id);
END $$;
CREATE FUNCTION public.admin_set_access(_store_id uuid, _action text, _until timestamptz, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin(); PERFORM public.admin_require_store_context(_store_id);
  PERFORM public.admin_set_access_core(_store_id, _action, _until, _reason);
END $$;
CREATE FUNCTION public.admin_assign_plan(_store_id uuid, _plan_id uuid, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin(); PERFORM public.admin_require_store_context(_store_id);
  PERFORM public.admin_assign_plan_core(_store_id, _plan_id, _reason);
END $$;
CREATE FUNCTION public.mdm_admin_action(_subscription_id uuid, _action text, _data jsonb, _reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin();
  PERFORM public.admin_require_store_context((SELECT store_id FROM mdm_subscriptions WHERE id = _subscription_id));
  RETURN public.mdm_admin_action_core(_subscription_id, _action, _data, _reason);
END $$;
CREATE FUNCTION public.mdm_admin_billing(_subscription_id uuid, _action text, _data jsonb, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin();
  PERFORM public.admin_require_store_context((SELECT store_id FROM mdm_subscriptions WHERE id = _subscription_id));
  PERFORM public.mdm_admin_billing_core(_subscription_id, _action, _data, _reason);
END $$;
CREATE FUNCTION public.mdm_admin_phone_status(_phone_id uuid, _status text, _data jsonb, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin();
  PERFORM public.admin_require_store_context((SELECT store_id FROM mdm_phones WHERE id = _phone_id));
  PERFORM public.mdm_admin_phone_status_core(_phone_id, _status, _data, _reason);
END $$;
CREATE FUNCTION public.mdm_admin_phones(_store_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin(); PERFORM public.admin_require_store_context(_store_id);
  RETURN public.mdm_admin_phones_core(_store_id);
END $$;
CREATE FUNCTION public.mdm_admin_resolve_request(_request_id uuid, _approve boolean, _note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin();
  PERFORM public.admin_require_store_context((SELECT store_id FROM mdm_requests WHERE id = _request_id));
  PERFORM public.mdm_admin_resolve_request_core(_request_id, _approve, _note);
END $$;

-- ===== Usuários =====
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
      'stores', (SELECT coalesce(jsonb_agg(jsonb_build_object('store_id', s.id, 'name', s.name, 'role', m.role) ORDER BY s.name), '[]')
                 FROM store_members m JOIN stores s ON s.id = m.store_id WHERE m.user_id = u.id)
    ) AS x FROM auth.users u WHERE u.deleted_at IS NULL LIMIT 5000) q), '[]');
END $$;

-- Concede ou retira papel de plataforma. Só o administrador principal; o alvo precisa ter e-mail confirmado.
CREATE OR REPLACE FUNCTION public.admin_set_platform_role(_user_id uuid, _role text, _grant boolean, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE u auth.users; _r text := btrim(coalesce(_reason, ''));
BEGIN
  PERFORM public.require_super_admin();
  IF _role NOT IN ('admin', 'super_admin') THEN RAISE EXCEPTION 'Papel inválido.'; END IF;
  IF length(_r) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Informe o motivo (5 a 500 caracteres).'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform_roles', 0));
  SELECT * INTO u FROM auth.users WHERE id = _user_id;
  IF NOT FOUND OR u.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Usuário não encontrado.'; END IF;
  PERFORM set_config('app.admin_reason', _r, true);
  IF _grant THEN
    IF u.email_confirmed_at IS NULL THEN RAISE EXCEPTION 'O usuário precisa confirmar o e-mail antes de receber um papel de plataforma.'; END IF;
    IF u.banned_until IS NOT NULL AND u.banned_until > now() THEN RAISE EXCEPTION 'Desbloqueie o usuário antes de conceder o papel.'; END IF;
    INSERT INTO user_roles (user_id, role) VALUES (_user_id, 'admin') ON CONFLICT (user_id, role) DO NOTHING;
    IF _role = 'super_admin' THEN
      INSERT INTO user_roles (user_id, role) VALUES (_user_id, _role::app_role) ON CONFLICT (user_id, role) DO NOTHING;
    END IF;
  ELSE
    IF _user_id = auth.uid() THEN RAISE EXCEPTION 'Você não pode retirar o seu próprio papel de plataforma.'; END IF;
    IF _role = 'admin' AND EXISTS (SELECT 1 FROM user_roles WHERE user_id = _user_id AND role::text = 'super_admin') THEN
      RAISE EXCEPTION 'Retire primeiro o papel de administrador principal.'; END IF;
    DELETE FROM user_roles WHERE user_id = _user_id AND role::text = _role;
  END IF;
END $$;

-- Bloqueia ou desbloqueia o login de um usuário (não apaga dados). Não vale para si nem para administradores.
CREATE OR REPLACE FUNCTION public.admin_set_user_blocked(_user_id uuid, _blocked boolean, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE u auth.users; _r text := btrim(coalesce(_reason, ''));
BEGIN
  PERFORM public.require_super_admin();
  IF length(_r) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Informe o motivo (5 a 500 caracteres).'; END IF;
  IF _user_id = auth.uid() THEN RAISE EXCEPTION 'Você não pode bloquear a sua própria conta.'; END IF;
  SELECT * INTO u FROM auth.users WHERE id = _user_id FOR UPDATE;
  IF NOT FOUND OR u.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Usuário não encontrado.'; END IF;
  IF _blocked AND EXISTS (SELECT 1 FROM user_roles WHERE user_id = _user_id) THEN
    RAISE EXCEPTION 'Retire o papel de plataforma antes de bloquear este usuário.'; END IF;
  UPDATE auth.users SET banned_until = CASE WHEN _blocked THEN 'infinity'::timestamptz END WHERE id = _user_id;
  IF _blocked AND to_regclass('auth.sessions') IS NOT NULL THEN
    EXECUTE 'DELETE FROM auth.sessions WHERE user_id = $1' USING _user_id; -- encerra os logins abertos
  END IF;
  INSERT INTO admin_audit (actor, action, reason, before, after)
  VALUES (auth.uid(), CASE WHEN _blocked THEN 'user_blocked' ELSE 'user_unblocked' END, _r,
    jsonb_build_object('user_id', _user_id, 'email', u.email, 'blocked', u.banned_until IS NOT NULL AND u.banned_until > now()),
    jsonb_build_object('user_id', _user_id, 'email', u.email, 'blocked', _blocked));
END $$;

-- ===== Configurações globais (lista fechada de chaves que o sistema usa) =====
CREATE TABLE IF NOT EXISTS public.platform_settings (
  key text PRIMARY KEY CHECK (key IN ('global_notice')),
  value jsonb NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_settings FROM anon, authenticated;
GRANT ALL ON public.platform_settings TO service_role;

-- Aviso global exibido a todos os usuários logados (só o que estiver ativo).
CREATE OR REPLACE FUNCTION public.platform_notice() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NULL; END IF;
  SELECT value INTO v FROM platform_settings WHERE key = 'global_notice';
  IF v IS NULL OR NOT coalesce((v->>'active')::boolean, false) OR coalesce(btrim(v->>'text'), '') = '' THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('text', v->>'text', 'level', coalesce(v->>'level', 'info'));
END $$;

CREATE OR REPLACE FUNCTION public.admin_settings() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin();
  RETURN coalesce((SELECT jsonb_object_agg(key, jsonb_build_object('value', value, 'updated_at', updated_at,
    'updated_by', (SELECT email FROM auth.users WHERE id = updated_by))) FROM platform_settings), '{}');
END $$;

CREATE OR REPLACE FUNCTION public.admin_set_setting(_key text, _value jsonb, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE b jsonb; _v jsonb; _r text := btrim(coalesce(_reason, ''));
BEGIN
  PERFORM public.require_super_admin();
  IF length(_r) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Informe o motivo (5 a 500 caracteres).'; END IF;
  IF _key = 'global_notice' THEN
    IF jsonb_typeof(_value) IS DISTINCT FROM 'object' OR length(coalesce(_value->>'text', '')) > 300
       OR coalesce(_value->>'level', 'info') NOT IN ('info', 'warning') THEN
      RAISE EXCEPTION 'Aviso inválido (texto até 300 caracteres; nível informação ou atenção).'; END IF;
    _v := jsonb_build_object('active', coalesce((_value->>'active')::boolean, false), 'text', btrim(coalesce(_value->>'text', '')),
      'level', coalesce(_value->>'level', 'info'));
  ELSE
    RAISE EXCEPTION 'Configuração desconhecida.';
  END IF;
  SELECT value INTO b FROM platform_settings WHERE key = _key FOR UPDATE;
  INSERT INTO platform_settings (key, value, updated_by, updated_at) VALUES (_key, _v, auth.uid(), now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
  INSERT INTO admin_audit (actor, action, reason, before, after)
  VALUES (auth.uid(), 'setting_changed', _r, jsonb_build_object('key', _key, 'value', b), jsonb_build_object('key', _key, 'value', _v));
END $$;

-- ===== Integrações: só situação por loja, nunca tokens ou chaves =====
CREATE OR REPLACE FUNCTION public.admin_integrations() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin();
  RETURN coalesce((SELECT jsonb_agg(x ORDER BY x->>'name') FROM (
    SELECT jsonb_build_object(
      'store_id', st.id, 'name', st.name,
      'whatsapp', (SELECT jsonb_build_object('status', w.status, 'checked_at', w.checked_at) FROM whatsapp_connections w
                   WHERE w.store_id = st.id ORDER BY w.created_at DESC LIMIT 1),
      'instagram', (SELECT jsonb_build_object('status', i.status, 'last_webhook_at', i.last_webhook_at) FROM instagram_connections i WHERE i.store_id = st.id),
      'google_contacts', (SELECT jsonb_build_object('status', g.status, 'last_sync_at', g.last_sync_at) FROM google_contacts_connections g WHERE g.store_id = st.id),
      'mercado_phone', (SELECT jsonb_build_object('import_from', m.import_from, 'last_run_at', m.last_run_at) FROM mercado_phone_import_state m WHERE m.store_id = st.id),
      'mdm', (SELECT jsonb_build_object('status', s.status) FROM mdm_subscriptions s WHERE s.store_id = st.id
              AND s.status NOT IN ('cancelada', 'recusada') ORDER BY s.created_at DESC LIMIT 1),
      'ai', (SELECT jsonb_build_object('enabled', a.enabled) FROM ai_settings a WHERE a.store_id = st.id)
    ) AS x FROM stores st) q), '[]');
END $$;

-- ===== Auditoria geral =====
CREATE OR REPLACE FUNCTION public.admin_audit_log(_limit integer DEFAULT 200, _store_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin();
  RETURN coalesce((SELECT jsonb_agg(x ORDER BY x->>'created_at' DESC) FROM (
    SELECT jsonb_build_object('id', a.id, 'created_at', a.created_at, 'action', a.action, 'reason', a.reason,
      'before', a.before, 'after', a.after, 'store_id', a.store_id, 'store', s.name,
      'actor', (SELECT email FROM auth.users u WHERE u.id = a.actor)) AS x
    FROM admin_audit a LEFT JOIN stores s ON s.id = a.store_id
    WHERE _store_id IS NULL OR a.store_id = _store_id
    ORDER BY a.created_at DESC LIMIT least(greatest(coalesce(_limit, 200), 1), 1000)) q), '[]');
END $$;

-- ===== Permissões de execução =====
REVOKE ALL ON FUNCTION public.is_platform_admin(), public.is_super_admin(), public.require_platform_admin(), public.require_super_admin(),
  public.platform_admin_status(), public.admin_open_store_context(uuid, text), public.admin_close_store_context(),
  public.admin_store_context_ok(uuid), public.admin_store_detail(uuid), public.admin_set_access(uuid, text, timestamptz, text),
  public.admin_assign_plan(uuid, uuid, text), public.mdm_admin_action(uuid, text, jsonb, text), public.mdm_admin_billing(uuid, text, jsonb, text),
  public.mdm_admin_phone_status(uuid, text, jsonb, text), public.mdm_admin_phones(uuid), public.mdm_admin_resolve_request(uuid, boolean, text),
  public.admin_users(), public.admin_set_platform_role(uuid, text, boolean, text), public.admin_set_user_blocked(uuid, boolean, text),
  public.platform_notice(), public.admin_settings(), public.admin_set_setting(text, jsonb, text), public.admin_integrations(),
  public.admin_audit_log(integer, uuid), public.user_roles_audit(), public.user_roles_keep_super_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_platform_admin(), public.is_super_admin(), public.platform_admin_status(),
  public.admin_open_store_context(uuid, text), public.admin_close_store_context(), public.admin_store_context_ok(uuid),
  public.admin_store_detail(uuid), public.admin_set_access(uuid, text, timestamptz, text), public.admin_assign_plan(uuid, uuid, text),
  public.mdm_admin_action(uuid, text, jsonb, text), public.mdm_admin_billing(uuid, text, jsonb, text),
  public.mdm_admin_phone_status(uuid, text, jsonb, text), public.mdm_admin_phones(uuid), public.mdm_admin_resolve_request(uuid, boolean, text),
  public.admin_users(), public.admin_set_platform_role(uuid, text, boolean, text), public.admin_set_user_blocked(uuid, boolean, text),
  public.platform_notice(), public.admin_settings(), public.admin_set_setting(text, jsonb, text), public.admin_integrations(),
  public.admin_audit_log(integer, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.require_platform_admin(), public.require_super_admin() TO authenticated, service_role;
