-- Notificações de vendas nos aplicativos (iPhone: APNs; Android: FCM) usando a MESMA fila da 0071.
-- Um aparelho nativo é uma linha de push_subscriptions com platform ios|android e endpoint "apns:<token>" /
-- "fcm:<token>" (sem chaves Web Push). Mesmas regras: um aparelho pertence a um usuário, troca de conta descarta
-- pendências, 404/410 desativa. Tudo só por service_role (server functions conferem o login).

ALTER TABLE public.push_subscriptions ADD COLUMN IF NOT EXISTS platform text NOT NULL DEFAULT 'web';
ALTER TABLE public.push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_endpoint_check;
ALTER TABLE public.push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_p256dh_check;
ALTER TABLE public.push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_auth_check;
ALTER TABLE public.push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_platform_check;
ALTER TABLE public.push_subscriptions ALTER COLUMN p256dh DROP NOT NULL, ALTER COLUMN auth DROP NOT NULL;
ALTER TABLE public.push_subscriptions ADD CONSTRAINT push_subscriptions_platform_check CHECK (
  -- coalesce: um CHECK nulo passaria; chave ausente no navegador deve ser recusada.
  length(endpoint) <= 1000 AND coalesce(CASE platform
    WHEN 'web' THEN endpoint ~ '^https://' AND p256dh IS NOT NULL AND auth IS NOT NULL AND length(p256dh) BETWEEN 20 AND 200 AND length(auth) BETWEEN 10 AND 100
    -- (regex do Postgres aceita no máximo {,255}: o tamanho é conferido com length)
    WHEN 'ios' THEN endpoint ~ '^apns:[0-9a-f]+$' AND length(endpoint) BETWEEN 37 AND 205 AND p256dh IS NULL AND auth IS NULL
    WHEN 'android' THEN endpoint ~ '^fcm:[A-Za-z0-9_:-]+$' AND length(endpoint) BETWEEN 24 AND 904 AND p256dh IS NULL AND auth IS NULL
    ELSE false END, false));

/** Aparelho nativo (token do APNs ou do FCM). Mesmo comportamento de push_subscribe na troca de conta. */
CREATE OR REPLACE FUNCTION public.push_subscribe_native(_user uuid, _platform text, _token text, _label text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _endpoint text; _id uuid; _prev uuid;
BEGIN
  IF _platform NOT IN ('ios', 'android') THEN RAISE EXCEPTION 'Plataforma inválida.'; END IF;
  _endpoint := CASE _platform WHEN 'ios' THEN 'apns:' || lower(_token) ELSE 'fcm:' || _token END;
  SELECT id, user_id INTO _id, _prev FROM push_subscriptions WHERE endpoint = _endpoint FOR UPDATE;
  IF _id IS NULL THEN
    INSERT INTO push_subscriptions (user_id, platform, endpoint, device_label)
    VALUES (_user, _platform, _endpoint, left(_label, 120)) RETURNING id INTO _id;
  ELSE
    IF _prev <> _user THEN
      UPDATE push_outbox SET status = 'descartada', last_error = 'Aparelho passou para outra conta'
       WHERE subscription_id = _id AND status IN ('pendente', 'erro');
    END IF;
    UPDATE push_subscriptions SET user_id = _user, device_label = left(_label, 120), updated_at = now(),
        disabled_at = NULL, disabled_reason = NULL, failure_count = 0
     WHERE id = _id;
  END IF;
  RETURN _id;
END $$;
REVOKE ALL ON FUNCTION public.push_subscribe_native(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_subscribe_native(uuid, text, text, text) TO service_role;

-- push_claim passa a informar a plataforma do aparelho (o resto é igual à 0071).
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
      'id', o.id, 'platform', s.platform, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth, 'user_id', n.user_id,
      'kind', n.kind, 'sale_id', n.sale_id, 'historical_sale_id', n.historical_sale_id,
      'total', n.payload->'total', 'hide_amount', hide,
      'seller_only', (SELECT role = 'seller' FROM store_members WHERE store_id = n.store_id AND user_id = n.user_id),
      'expires_at', o.expires_at);
  END LOOP;
  RETURN _out;
END $$;
REVOKE ALL ON FUNCTION public.push_claim(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_claim(int) TO service_role;
