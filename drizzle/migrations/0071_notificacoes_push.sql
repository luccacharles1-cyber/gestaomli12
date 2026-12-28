-- Notificações de vendas no celular (Web Push) + central de notificações para toda a equipe.
--
-- Gatilhos (eventos confirmados no banco, nunca o navegador):
--   * venda do Gestão concluída: o gatilho existente notify_sale_owners (CONSTRAINT TRIGGER, roda no COMMIT da venda;
--     se a venda falhar, nada é criado). Só status 'concluida'; vendas canceladas, edições e pagamentos não notificam.
--   * venda do Mercado Phone importada pela sincronização automática (lote com client_token 'mp-api-%'), só se vendida
--     HOJE (America/Sao_Paulo). Importações por planilha, PDF ou Chrome e vendas antigas nunca notificam.
-- Destinatários por loja (sale_notify_scope): dono = todas por padrão; gerente = só as próprias por padrão (pode
-- escolher todas, pois já lê as vendas da loja pela RLS); vendedor = só as próprias (nunca todas). Membro desativado
-- ou loja sem acesso = nenhuma. "Própria" = sales.seller_id do usuário, ou o vendedor do Mercado Phone igual ao
-- store_members.mp_seller_name dele.
-- Entrega: cada notificação nova gera, na mesma transação, uma linha em push_outbox por aparelho ativo do usuário
-- (UNIQUE notificação + aparelho = idempotente). Uma falha aqui só gera WARNING: a venda nunca é desfeita.
-- O envio é feito por uma tarefa agendada (push_claim / push_finish, só service_role), que confere de novo a permissão
-- antes de cada envio, respeita a validade (2 h) e tenta de novo só em falha temporária (até 5 vezes, intervalo
-- crescente). "aceita" = aceita pelo serviço de push; não há confirmação de entrega ou leitura.

-- ---------- Preferências por loja e usuário ----------
CREATE TABLE IF NOT EXISTS public.sale_notification_prefs (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (scope IN ('todas', 'proprias', 'nenhuma')),
  hide_amount boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, user_id)
);
ALTER TABLE public.sale_notification_prefs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sale_notification_prefs FROM anon, authenticated;
GRANT SELECT ON public.sale_notification_prefs TO authenticated;
GRANT ALL ON public.sale_notification_prefs TO service_role;
DROP POLICY IF EXISTS "own sale notification prefs" ON public.sale_notification_prefs;
CREATE POLICY "own sale notification prefs" ON public.sale_notification_prefs FOR SELECT TO authenticated
  USING (user_id = auth.uid());

/** Escopo efetivo: 'todas' | 'proprias' | 'nenhuma'. */
CREATE OR REPLACE FUNCTION public.sale_notify_scope(_store uuid, _user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce((
    SELECT CASE
      WHEN m.deactivated_at IS NOT NULL OR NOT store_access_ok(_store) THEN 'nenhuma'
      WHEN m.role = 'seller' THEN CASE WHEN p.scope = 'nenhuma' THEN 'nenhuma' ELSE 'proprias' END
      ELSE coalesce(p.scope, CASE WHEN m.role = 'owner' THEN 'todas' ELSE 'proprias' END)
    END
    FROM store_members m
    LEFT JOIN sale_notification_prefs p ON p.store_id = m.store_id AND p.user_id = m.user_id
    WHERE m.store_id = _store AND m.user_id = _user), 'nenhuma')
$$;
REVOKE ALL ON FUNCTION public.sale_notify_scope(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sale_notify_scope(uuid, uuid) TO service_role;

/** Preferências do próprio usuário nesta loja (mesmas regras de sale_notify_scope). */
CREATE OR REPLACE FUNCTION public.sale_notification_prefs_get(_store uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT CASE WHEN m.user_id IS NULL THEN NULL ELSE jsonb_build_object(
    'scope', sale_notify_scope(_store, auth.uid()),
    'hide_amount', coalesce(p.hide_amount, false),
    'can_all', m.role <> 'seller') END
  FROM (SELECT 1) x
  LEFT JOIN store_members m ON m.store_id = _store AND m.user_id = auth.uid() AND m.deactivated_at IS NULL
  LEFT JOIN sale_notification_prefs p ON p.store_id = _store AND p.user_id = auth.uid()
$$;
REVOKE ALL ON FUNCTION public.sale_notification_prefs_get(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sale_notification_prefs_get(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.sale_notification_prefs_save(_store uuid, _scope text, _hide_amount boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r text;
BEGIN
  SELECT role::text INTO r FROM store_members WHERE store_id = _store AND user_id = auth.uid() AND deactivated_at IS NULL;
  IF r IS NULL THEN RAISE EXCEPTION 'Sem acesso a esta loja.' USING ERRCODE = '42501'; END IF;
  IF _scope NOT IN ('todas', 'proprias', 'nenhuma') THEN RAISE EXCEPTION 'Opção inválida.'; END IF;
  IF _scope = 'todas' AND r = 'seller' THEN
    RAISE EXCEPTION 'O perfil Vendedor recebe só as próprias vendas.' USING ERRCODE = '42501';
  END IF;
  INSERT INTO sale_notification_prefs (store_id, user_id, scope, hide_amount, updated_at)
  VALUES (_store, auth.uid(), _scope, coalesce(_hide_amount, false), now())
  ON CONFLICT (store_id, user_id) DO UPDATE SET scope = EXCLUDED.scope, hide_amount = EXCLUDED.hide_amount, updated_at = now();
  RETURN sale_notification_prefs_get(_store);
END $$;
REVOKE ALL ON FUNCTION public.sale_notification_prefs_save(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sale_notification_prefs_save(uuid, text, boolean) TO authenticated;

-- ---------- Central de notificações ----------
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS historical_sale_id uuid REFERENCES public.historical_sales(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS is_own boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS notifications_user_kind_hist_key
  ON public.notifications (user_id, kind, historical_sale_id) WHERE historical_sale_id IS NOT NULL;

/** Marca como lidas todas as notificações do usuário nesta loja. */
CREATE OR REPLACE FUNCTION public.mark_all_notifications_read(_store uuid) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE n int;
BEGIN
  UPDATE notifications SET read_at = now() WHERE user_id = auth.uid() AND store_id = _store AND read_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.mark_all_notifications_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_all_notifications_read(uuid) TO authenticated;

-- Venda do Gestão concluída (mesmo gatilho no COMMIT; agora para todos os destinatários pelas preferências).
CREATE OR REPLACE FUNCTION public.notify_sale_owners() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE _p jsonb;
BEGIN
  IF NEW.status <> 'concluida' OR NOT EXISTS (SELECT 1 FROM public.sales WHERE id = NEW.id) THEN RETURN NULL; END IF;
  _p := jsonb_build_object('seller', (SELECT email FROM public.store_members WHERE store_id = NEW.store_id AND user_id = NEW.seller_id),
    'total', NEW.total, 'receipt_number', NEW.receipt_number, 'sold_at', NEW.created_at, 'items',
    (SELECT coalesce(string_agg(label, ', '), '') FROM (
      SELECT trim(d.brand || ' ' || d.model || coalesce(' ' || d.storage, '')) AS label FROM public.sale_items si JOIN public.devices d ON d.id = si.device_id WHERE si.sale_id = NEW.id
      UNION ALL SELECT p.quantity::text || 'x ' || p.name FROM public.sale_product_items p WHERE p.sale_id = NEW.id) items));
  INSERT INTO public.notifications (store_id, user_id, kind, sale_id, payload, is_own)
  SELECT NEW.store_id, m.user_id, 'sale_completed', NEW.id, _p, m.user_id = NEW.seller_id
    FROM public.store_members m
   WHERE m.store_id = NEW.store_id
     AND (public.sale_notify_scope(NEW.store_id, m.user_id) = 'todas'
          OR (public.sale_notify_scope(NEW.store_id, m.user_id) = 'proprias' AND m.user_id = NEW.seller_id))
  ON CONFLICT (user_id, kind, sale_id) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN others THEN
  -- Notificação nunca impede a venda.
  RAISE WARNING 'notify_sale_owners: %', SQLERRM;
  RETURN NULL;
END $function$;

-- Venda nova vinda da sincronização automática do Mercado Phone (só de hoje).
CREATE OR REPLACE FUNCTION public.notify_mp_sale() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE _p jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.historical_sales WHERE id = NEW.id) THEN RETURN NULL; END IF;
  IF NEW.sold_on <> (now() AT TIME ZONE 'America/Sao_Paulo')::date THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sale_history_imports i WHERE i.id = NEW.import_id AND i.client_token LIKE 'mp-api-%') THEN
    RETURN NULL;
  END IF;
  _p := jsonb_build_object('seller', NEW.seller_name, 'total', NEW.total, 'source_sale_id', NEW.source_sale_id,
    'sold_at', NEW.sold_on, 'origin', 'Mercado Phone', 'items',
    (SELECT coalesce(string_agg(CASE WHEN i.quantity > 1 THEN i.quantity::text || 'x ' ELSE '' END || i.description, ', ' ORDER BY i.position), '')
       FROM public.historical_sale_items i WHERE i.historical_sale_id = NEW.id));
  INSERT INTO public.notifications (store_id, user_id, kind, historical_sale_id, payload, is_own)
  SELECT NEW.store_id, m.user_id, 'mp_sale', NEW.id, _p,
         coalesce(lower(btrim(m.mp_seller_name)) = lower(btrim(NEW.seller_name)), false)
    FROM public.store_members m
   WHERE m.store_id = NEW.store_id
     AND (public.sale_notify_scope(NEW.store_id, m.user_id) = 'todas'
          OR (public.sale_notify_scope(NEW.store_id, m.user_id) = 'proprias'
              AND coalesce(lower(btrim(m.mp_seller_name)) = lower(btrim(NEW.seller_name)), false)))
  ON CONFLICT DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN others THEN
  RAISE WARNING 'notify_mp_sale: %', SQLERRM;
  RETURN NULL;
END $function$;
DROP TRIGGER IF EXISTS notify_mp_sale ON public.historical_sales;
CREATE CONSTRAINT TRIGGER notify_mp_sale AFTER INSERT ON public.historical_sales DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.notify_mp_sale();
REVOKE ALL ON FUNCTION public.notify_mp_sale() FROM PUBLIC, anon, authenticated;

-- ---------- Aparelhos inscritos (Web Push) ----------
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE CHECK (endpoint ~ '^https://' AND length(endpoint) <= 1000),
  p256dh text NOT NULL CHECK (length(p256dh) BETWEEN 20 AND 200),
  auth text NOT NULL CHECK (length(auth) BETWEEN 10 AND 100),
  device_label text CHECK (length(device_label) <= 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_success_at timestamptz,
  last_failure_at timestamptz,
  failure_count int NOT NULL DEFAULT 0,
  disabled_at timestamptz,
  disabled_reason text
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON public.push_subscriptions (user_id) WHERE disabled_at IS NULL;
-- Chaves do aparelho: sem políticas. Só o servidor (service_role) lê e grava.
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_subscriptions FROM anon, authenticated;
GRANT ALL ON public.push_subscriptions TO service_role;

CREATE TABLE IF NOT EXISTS public.push_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid REFERENCES public.notifications(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL REFERENCES public.push_subscriptions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  store_id uuid REFERENCES public.stores(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('venda', 'teste')),
  status text NOT NULL DEFAULT 'pendente'
    CHECK (status IN ('pendente', 'enviando', 'aceita', 'erro', 'falhou', 'incerta', 'expirada', 'descartada', 'bloqueada')),
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz,
  accepted_at timestamptz,
  last_code int,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (notification_id, subscription_id)
);
CREATE INDEX IF NOT EXISTS push_outbox_due_idx ON public.push_outbox (next_attempt_at) WHERE status IN ('pendente', 'erro');
CREATE INDEX IF NOT EXISTS push_outbox_test_idx ON public.push_outbox (user_id, created_at) WHERE kind = 'teste';
ALTER TABLE public.push_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_outbox FROM anon, authenticated;
GRANT ALL ON public.push_outbox TO service_role;

-- Cada notificação de venda nova vira um envio por aparelho ativo do usuário (mesma transação da notificação).
CREATE OR REPLACE FUNCTION public.notifications_enqueue_push() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.kind NOT IN ('sale_completed', 'mp_sale') THEN RETURN NULL; END IF;
  INSERT INTO push_outbox (notification_id, subscription_id, user_id, store_id, kind, expires_at)
  SELECT NEW.id, s.id, NEW.user_id, NEW.store_id, 'venda', NEW.created_at + interval '2 hours'
    FROM push_subscriptions s WHERE s.user_id = NEW.user_id AND s.disabled_at IS NULL
  ON CONFLICT (notification_id, subscription_id) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN others THEN
  RAISE WARNING 'notifications_enqueue_push: %', SQLERRM;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS notifications_enqueue_push ON public.notifications;
CREATE TRIGGER notifications_enqueue_push AFTER INSERT ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.notifications_enqueue_push();
REVOKE ALL ON FUNCTION public.notifications_enqueue_push() FROM PUBLIC, anon, authenticated;

/**
 * Inscreve (ou reatribui) este aparelho ao usuário. O mesmo endereço de push só pertence a um usuário: ao trocar de
 * conta no aparelho, os envios pendentes da conta anterior para ele são descartados.
 */
CREATE OR REPLACE FUNCTION public.push_subscribe(_user uuid, _endpoint text, _p256dh text, _auth text, _label text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _id uuid; _prev uuid;
BEGIN
  SELECT id, user_id INTO _id, _prev FROM push_subscriptions WHERE endpoint = _endpoint FOR UPDATE;
  IF _id IS NULL THEN
    INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, device_label)
    VALUES (_user, _endpoint, _p256dh, _auth, left(_label, 120)) RETURNING id INTO _id;
  ELSE
    IF _prev <> _user THEN
      UPDATE push_outbox SET status = 'descartada', last_error = 'Aparelho passou para outra conta'
       WHERE subscription_id = _id AND status IN ('pendente', 'erro');
    END IF;
    UPDATE push_subscriptions SET user_id = _user, p256dh = _p256dh, auth = _auth, device_label = left(_label, 120),
        updated_at = now(), disabled_at = NULL, disabled_reason = NULL, failure_count = 0
     WHERE id = _id;
  END IF;
  RETURN _id;
END $$;
REVOKE ALL ON FUNCTION public.push_subscribe(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_subscribe(uuid, text, text, text, text) TO service_role;

/** Desativa este aparelho (sair da conta, "Desativar neste celular" ou aparelho de outra conta). */
CREATE OR REPLACE FUNCTION public.push_unsubscribe(_endpoint text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _id uuid;
BEGIN
  DELETE FROM push_subscriptions WHERE endpoint = _endpoint RETURNING id INTO _id;
  RETURN _id IS NOT NULL;
END $$;
REVOKE ALL ON FUNCTION public.push_unsubscribe(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_unsubscribe(text) TO service_role;

/** Teste só para o próprio aparelho: até 3 a cada 10 minutos por usuário. */
CREATE OR REPLACE FUNCTION public.push_test_start(_user uuid, _endpoint text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _sub uuid; _id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('push_test:' || _user::text, 0));
  SELECT id INTO _sub FROM push_subscriptions WHERE endpoint = _endpoint AND user_id = _user AND disabled_at IS NULL;
  IF _sub IS NULL THEN RAISE EXCEPTION 'Este aparelho não está cadastrado para notificações.'; END IF;
  IF (SELECT count(*) FROM push_outbox WHERE user_id = _user AND kind = 'teste' AND created_at > now() - interval '10 minutes') >= 3 THEN
    RAISE EXCEPTION 'Limite de testes atingido. Tente de novo em alguns minutos.';
  END IF;
  INSERT INTO push_outbox (subscription_id, user_id, kind, status, attempts, claimed_at, expires_at)
  VALUES (_sub, _user, 'teste', 'enviando', 1, now(), now() + interval '5 minutes') RETURNING id INTO _id;
  RETURN _id;
END $$;
REVOKE ALL ON FUNCTION public.push_test_start(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_test_start(uuid, text) TO service_role;

/**
 * Pega até _limit envios vencidos (SKIP LOCKED) e confere de novo, no momento do envio: validade, aparelho ativo e do
 * mesmo usuário, e permissão (sale_notify_scope). Envio preso em 'enviando' há mais de 5 minutos vira 'incerta' e não
 * é reenviado (evita duplicar). Devolve só o necessário para montar a mensagem.
 */
CREATE OR REPLACE FUNCTION public.push_claim(_limit int) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE o record; _out jsonb := '[]'::jsonb; sc text; n notifications%ROWTYPE; s push_subscriptions%ROWTYPE; hide boolean;
BEGIN
  UPDATE push_outbox SET status = 'incerta', last_error = 'Sem resposta do envio'
   WHERE status = 'enviando' AND claimed_at < now() - interval '5 minutes';
  FOR o IN SELECT * FROM push_outbox
            WHERE status IN ('pendente', 'erro') AND next_attempt_at <= now() AND kind = 'venda'
            ORDER BY next_attempt_at LIMIT greatest(1, least(_limit, 100)) FOR UPDATE SKIP LOCKED LOOP
    IF o.expires_at < now() THEN
      UPDATE push_outbox SET status = 'expirada' WHERE id = o.id; CONTINUE;
    END IF;
    SELECT * INTO s FROM push_subscriptions WHERE id = o.subscription_id;
    SELECT * INTO n FROM notifications WHERE id = o.notification_id;
    sc := CASE WHEN n.id IS NULL THEN 'nenhuma' ELSE sale_notify_scope(n.store_id, n.user_id) END;
    IF s.id IS NULL OR s.disabled_at IS NOT NULL OR s.user_id <> o.user_id OR n.user_id <> o.user_id
       OR sc = 'nenhuma' OR (sc = 'proprias' AND NOT n.is_own) THEN
      UPDATE push_outbox SET status = 'bloqueada', last_error = 'Sem permissão ou aparelho inativo no momento do envio' WHERE id = o.id;
      CONTINUE;
    END IF;
    SELECT coalesce(p.hide_amount, false) INTO hide FROM (SELECT 1) x
      LEFT JOIN sale_notification_prefs p ON p.store_id = n.store_id AND p.user_id = n.user_id;
    UPDATE push_outbox SET status = 'enviando', attempts = attempts + 1, claimed_at = now() WHERE id = o.id;
    _out := _out || jsonb_build_object(
      'id', o.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth, 'user_id', n.user_id,
      'kind', n.kind, 'sale_id', n.sale_id, 'historical_sale_id', n.historical_sale_id,
      'total', n.payload->'total', 'hide_amount', hide,
      'seller_only', (SELECT role = 'seller' FROM store_members WHERE store_id = n.store_id AND user_id = n.user_id),
      'expires_at', o.expires_at);
  END LOOP;
  RETURN _out;
END $$;
REVOKE ALL ON FUNCTION public.push_claim(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_claim(int) TO service_role;

/**
 * Resultado de um envio. _outcome: aceita | temporaria | permanente | inscricao_invalida.
 * Temporária: nova tentativa em 1, 2, 4, 8 min (5 tentativas no total). Inscrição inválida (404/410): aparelho desativado.
 */
CREATE OR REPLACE FUNCTION public.push_finish(_id uuid, _outcome text, _code int, _error text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE o record; st text;
BEGIN
  SELECT * INTO o FROM push_outbox WHERE id = _id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  IF o.status <> 'enviando' THEN RETURN o.status; END IF;
  st := CASE _outcome
    WHEN 'aceita' THEN 'aceita'
    WHEN 'inscricao_invalida' THEN 'descartada'
    WHEN 'temporaria' THEN CASE WHEN o.attempts >= 5 OR o.kind = 'teste' THEN 'falhou' ELSE 'erro' END
    ELSE 'falhou' END;
  UPDATE push_outbox SET status = st, last_code = _code, last_error = left(_error, 300),
      accepted_at = CASE WHEN st = 'aceita' THEN now() END,
      next_attempt_at = CASE WHEN st = 'erro' THEN now() + make_interval(mins => power(2, o.attempts - 1)::int) ELSE next_attempt_at END
   WHERE id = _id;
  IF st = 'aceita' THEN
    UPDATE push_subscriptions SET last_success_at = now(), failure_count = 0 WHERE id = o.subscription_id;
  ELSIF st = 'descartada' THEN
    UPDATE push_subscriptions SET disabled_at = now(), disabled_reason = 'Inscrição expirada ou removida pelo serviço de push'
     WHERE id = o.subscription_id;
    UPDATE push_outbox SET status = 'descartada', last_error = 'Inscrição expirada'
     WHERE subscription_id = o.subscription_id AND status IN ('pendente', 'erro');
  ELSE
    UPDATE push_subscriptions SET last_failure_at = now(), failure_count = failure_count + 1 WHERE id = o.subscription_id;
  END IF;
  RETURN st;
END $$;
REVOKE ALL ON FUNCTION public.push_finish(uuid, text, int, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_finish(uuid, text, int, text) TO service_role;
