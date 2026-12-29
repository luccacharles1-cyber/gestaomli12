-- MDM: bloquear e desbloquear um iPhone pelo Gestão, trocando a política dele na NinjaOne (PATCH /v2/device/{id}, policyId).
--   * A API pública da NinjaOne (2.0.9) não tem comando de bloqueio nem altera o conteúdo de uma política. Por isso há duas
--     políticas: a normal (0069) e a de bloqueio, cujo perfil a pessoa cola na NinjaOne e informa que aplicou.
--   * Pedido: permissão mdm_remote, organização vinculada (para bloquear, por conta com cortesia válida), número de série, motivo. O servidor
--     confere na API que o aparelho é daquela organização e tem o mesmo número de série antes de trocar a política.
--   * "enviado" = a NinjaOne aceitou a troca; não prova que o iPhone já aplicou. Nada é automático por atraso ou cancelamento.

ALTER TABLE public.mdm_restriction_profiles
  ADD COLUMN locked_policy_id bigint CHECK (locked_policy_id > 0),
  ADD COLUMN locked_policy_name text CHECK (length(locked_policy_name) BETWEEN 1 AND 300),
  ADD COLUMN locked_applied_revision int,
  ADD COLUMN locked_applied_at timestamptz,
  ADD CONSTRAINT mdm_restriction_profiles_locked_pair CHECK ((locked_policy_id IS NULL) = (locked_policy_name IS NULL)),
  ADD CONSTRAINT mdm_restriction_profiles_two_policies CHECK (locked_policy_id <> policy_id);

ALTER TABLE public.mdm_phone_commands
  ADD COLUMN reason text CHECK (length(reason) BETWEEN 5 AND 300),
  ADD COLUMN client_token text;
CREATE UNIQUE INDEX mdm_phone_commands_token ON public.mdm_phone_commands (store_id, client_token) WHERE client_token IS NOT NULL;

CREATE OR REPLACE FUNCTION public.mdm_restrictions_json(_p public.mdm_restriction_profiles) RETURNS jsonb
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object('keys', to_jsonb(_p.keys), 'update_delay_days', _p.update_delay_days, 'revision', _p.revision,
    'profile_uuid', _p.profile_uuid, 'payload_uuid', _p.payload_uuid, 'policy_id', _p.policy_id, 'policy_name', _p.policy_name,
    'applied_revision', _p.applied_revision, 'applied_at', _p.applied_at, 'updated_at', _p.updated_at,
    'locked_policy_id', _p.locked_policy_id, 'locked_policy_name', _p.locked_policy_name,
    'locked_applied_revision', _p.locked_applied_revision, 'locked_applied_at', _p.locked_applied_at) $$;

-- Igual à 0069, recusando a política que já é a de bloqueio.
CREATE OR REPLACE FUNCTION public.mdm_restrictions_set_policy(_store_id uuid, _policy_id bigint, _policy_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_restriction_profiles; _n text := left(btrim(coalesce(_policy_name, '')), 300);
BEGIN
  IF NOT public.mdm_is_complimentary(_store_id) THEN RAISE EXCEPTION 'Sem acesso às restrições do MDM desta loja.'; END IF;
  IF _policy_id IS NULL OR _policy_id <= 0 OR _n = '' THEN RAISE EXCEPTION 'Política inválida.'; END IF;
  IF public.mdm_ninjaone_link_get(_store_id) IS NULL THEN RAISE EXCEPTION 'Vincule uma organização da NinjaOne antes de escolher a política.'; END IF;
  INSERT INTO mdm_restriction_profiles (store_id) VALUES (_store_id) ON CONFLICT (store_id) DO NOTHING;
  SELECT * INTO p FROM mdm_restriction_profiles WHERE store_id = _store_id FOR UPDATE;
  IF p.locked_policy_id = _policy_id THEN RAISE EXCEPTION 'Esta já é a política de bloqueio. A política normal precisa ser outra.'; END IF;
  IF p.policy_id IS DISTINCT FROM _policy_id THEN
    UPDATE mdm_restriction_profiles SET policy_id = _policy_id, policy_name = _n, applied_revision = NULL, applied_at = NULL,
      applied_by = NULL, updated_at = now() WHERE store_id = _store_id RETURNING * INTO p;
    PERFORM public.mdm_log(_store_id, 'restricoes_politica', 'loja', _store_id, ARRAY['policy_id'], NULL);
  END IF;
  RETURN public.mdm_restrictions_json(p);
END $$;

-- Política de bloqueio (o servidor já conferiu na API que existe e é de iPhone). Trocar zera o "aplicado".
CREATE FUNCTION public.mdm_lock_set_policy(_store_id uuid, _policy_id bigint, _policy_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_restriction_profiles; _n text := left(btrim(coalesce(_policy_name, '')), 300);
BEGIN
  IF NOT public.mdm_is_complimentary(_store_id) THEN RAISE EXCEPTION 'Sem acesso às restrições do MDM desta loja.'; END IF;
  IF _policy_id IS NULL OR _policy_id <= 0 OR _n = '' THEN RAISE EXCEPTION 'Política inválida.'; END IF;
  IF public.mdm_ninjaone_link_get(_store_id) IS NULL THEN RAISE EXCEPTION 'Vincule uma organização da NinjaOne antes de escolher a política.'; END IF;
  SELECT * INTO p FROM mdm_restriction_profiles WHERE store_id = _store_id FOR UPDATE;
  IF NOT FOUND OR p.policy_id IS NULL THEN RAISE EXCEPTION 'Escolha antes a política normal, em Restrições do iPhone.'; END IF;
  IF p.policy_id = _policy_id THEN RAISE EXCEPTION 'Esta é a política normal. A de bloqueio precisa ser outra.'; END IF;
  IF p.locked_policy_id IS DISTINCT FROM _policy_id THEN
    UPDATE mdm_restriction_profiles SET locked_policy_id = _policy_id, locked_policy_name = _n, locked_applied_revision = NULL,
      locked_applied_at = NULL, updated_at = now() WHERE store_id = _store_id RETURNING * INTO p;
    PERFORM public.mdm_log(_store_id, 'bloqueio_politica', 'loja', _store_id, ARRAY['locked_policy_id'], NULL);
  END IF;
  RETURN public.mdm_restrictions_json(p);
END $$;

-- A pessoa informa que colou o perfil de bloqueio na política de bloqueio.
CREATE FUNCTION public.mdm_lock_confirm(_store_id uuid, _revision int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_restriction_profiles;
BEGIN
  IF NOT public.mdm_is_complimentary(_store_id) THEN RAISE EXCEPTION 'Sem acesso às restrições do MDM desta loja.'; END IF;
  SELECT * INTO p FROM mdm_restriction_profiles WHERE store_id = _store_id FOR UPDATE;
  IF NOT FOUND OR p.locked_policy_id IS NULL THEN RAISE EXCEPTION 'Escolha a política de bloqueio antes de confirmar.'; END IF;
  IF p.revision IS DISTINCT FROM _revision THEN
    RAISE EXCEPTION 'As restrições foram alteradas em outra tela. Abra de novo para ver a versão atual.';
  END IF;
  IF p.locked_applied_revision IS DISTINCT FROM p.revision THEN
    UPDATE mdm_restriction_profiles SET locked_applied_revision = p.revision, locked_applied_at = now()
    WHERE store_id = _store_id RETURNING * INTO p;
    PERFORM public.mdm_log(_store_id, 'bloqueio_aplicado', 'loja', _store_id, '{}', NULL);
  END IF;
  RETURN public.mdm_restrictions_json(p);
END $$;

-- Abre o pedido e devolve ao servidor o que ele precisa para falar com a NinjaOne. replay = mesmo client_token.
CREATE FUNCTION public.mdm_phone_lock_begin(_phone_id uuid, _action text, _reason text, _client_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_phones; r mdm_restriction_profiles; c mdm_phone_commands; _org bigint; _policy bigint; _why text := btrim(coalesce(_reason, ''));
BEGIN
  SELECT * INTO p FROM mdm_phones WHERE id = _phone_id FOR UPDATE;
  IF NOT FOUND OR NOT public.has_store_permission(p.store_id, 'mdm_remote') THEN
    RAISE EXCEPTION 'Sem permissão para ações remotas neste telefone.';
  END IF;
  IF _action IS NULL OR _action NOT IN ('bloquear', 'desbloquear') THEN RAISE EXCEPTION 'Ação inválida.'; END IF;
  IF length(_why) NOT BETWEEN 5 AND 300 THEN RAISE EXCEPTION 'Informe o motivo (de 5 a 300 caracteres).'; END IF;
  IF length(coalesce(_client_token, '')) NOT BETWEEN 8 AND 100 THEN RAISE EXCEPTION 'Pedido inválido.'; END IF;

  SELECT * INTO c FROM mdm_phone_commands WHERE store_id = p.store_id AND client_token = _client_token;
  IF FOUND THEN
    IF c.phone_id <> p.id OR c.command <> _action THEN RAISE EXCEPTION 'Pedido inválido.'; END IF;
    RETURN jsonb_build_object('id', c.id, 'replay', true, 'status', c.status, 'note', c.result_note);
  END IF;

  -- Bloquear exige que quem vinculou a organização siga proprietário da loja com a cortesia do MDM. Desbloquear não:
  -- o fim da cortesia não pode deixar o iPhone de um cliente preso.
  SELECT l.organization_id INTO _org FROM mdm_ninjaone_links l
  WHERE l.store_id = p.store_id AND (_action = 'desbloquear' OR EXISTS (
    SELECT 1 FROM store_members m JOIN mdm_complimentary_users cu ON cu.user_id = m.user_id
      JOIN auth.users u ON u.id = m.user_id AND u.email_confirmed_at IS NOT NULL AND lower(u.email) = lower(cu.email)
    WHERE m.store_id = l.store_id AND m.user_id = l.user_id AND m.role = 'owner'));
  IF _org IS NULL THEN RAISE EXCEPTION 'A NinjaOne não está vinculada a esta loja.'; END IF;
  IF p.serial_number IS NULL THEN RAISE EXCEPTION 'Cadastre o número de série deste iPhone: é por ele que o aparelho é conferido na NinjaOne.'; END IF;

  SELECT * INTO r FROM mdm_restriction_profiles WHERE store_id = p.store_id;
  IF _action = 'bloquear' THEN
    IF r.policy_id IS NULL OR r.locked_policy_id IS NULL OR r.locked_applied_revision IS NULL THEN
      RAISE EXCEPTION 'Configure antes a política de bloqueio, em Restrições do iPhone.';
    END IF;
    _policy := r.locked_policy_id;
  ELSE
    IF r.policy_id IS NULL THEN RAISE EXCEPTION 'Escolha antes a política normal, em Restrições do iPhone.'; END IF;
    _policy := r.policy_id;
  END IF;

  IF EXISTS (SELECT 1 FROM mdm_phone_commands WHERE phone_id = p.id AND status = 'solicitado' AND requested_at > now() - interval '2 minutes') THEN
    RAISE EXCEPTION 'Já há um pedido em andamento para este iPhone. Aguarde e tente de novo.';
  END IF;
  UPDATE mdm_phone_commands SET status = 'falhou', status_at = now(), result_note = 'Sem resposta do servidor. Confira a política do aparelho na NinjaOne.'
  WHERE phone_id = p.id AND status = 'solicitado';

  INSERT INTO mdm_phone_commands (store_id, phone_id, command, status, requested_by, reason, client_token)
  VALUES (p.store_id, p.id, _action, 'solicitado', auth.uid(), _why, _client_token) RETURNING * INTO c;
  PERFORM public.mdm_log(p.store_id, CASE _action WHEN 'bloquear' THEN 'bloqueio_pedido' ELSE 'desbloqueio_pedido' END, 'telefone', p.id, '{}', NULL);
  RETURN jsonb_build_object('id', c.id, 'replay', false, 'status', c.status, 'organization_id', _org,
    'serial_number', p.serial_number, 'policy_id', _policy);
END $$;

-- Resultado, gravado só pelo servidor (service_role). Pedido já concluído não muda.
CREATE FUNCTION public.mdm_phone_lock_finish(_command_id uuid, _ok boolean, _provider_ref text, _note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c mdm_phone_commands;
BEGIN
  UPDATE mdm_phone_commands SET status = CASE WHEN _ok THEN 'enviado' ELSE 'falhou' END, status_at = now(),
    provider_ref = left(_provider_ref, 100), result_note = left(_note, 300)
  WHERE id = _command_id AND status = 'solicitado' RETURNING * INTO c;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO mdm_activity (store_id, actor, action, entity, entity_id)
  VALUES (c.store_id, c.requested_by, CASE c.command WHEN 'bloquear' THEN 'bloqueio_' ELSE 'desbloqueio_' END || c.status, 'telefone', c.phone_id);
END $$;

REVOKE ALL ON FUNCTION public.mdm_lock_set_policy(uuid, bigint, text), public.mdm_lock_confirm(uuid, int),
  public.mdm_phone_lock_begin(uuid, text, text, text), public.mdm_phone_lock_finish(uuid, boolean, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdm_lock_set_policy(uuid, bigint, text), public.mdm_lock_confirm(uuid, int),
  public.mdm_phone_lock_begin(uuid, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mdm_phone_lock_finish(uuid, boolean, text, text) TO service_role;
