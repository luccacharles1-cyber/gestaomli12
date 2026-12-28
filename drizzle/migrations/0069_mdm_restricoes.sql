-- MDM: restrições do iPhone, ligadas à política iOS da NinjaOne.
--   * A API pública da NinjaOne (2.0.9) lista políticas, mas não altera as restrições delas. Por isso guardamos aqui o
--     que a loja escolheu; o servidor gera o perfil da Apple e a pessoa o cola na política ("Custom payload").
--   * "Aplicado" é informado pela pessoa (applied_revision), nunca presumido. Nenhum comando é enviado aos aparelhos.
--   * Mesmo acesso do vínculo NinjaOne (0058): mdm_is_complimentary. Tabela sem políticas: só pelas funções abaixo.

CREATE TABLE public.mdm_restriction_profiles (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  keys text[] NOT NULL DEFAULT '{}',
  update_delay_days int NOT NULL DEFAULT 30 CHECK (update_delay_days BETWEEN 1 AND 90),
  revision int NOT NULL DEFAULT 0,
  -- Fixos por loja: a NinjaOne recusa editar um payload quando o identificador ou o UUID mudam.
  profile_uuid uuid NOT NULL DEFAULT gen_random_uuid(),
  payload_uuid uuid NOT NULL DEFAULT gen_random_uuid(),
  policy_id bigint CHECK (policy_id > 0),
  policy_name text CHECK (length(policy_name) BETWEEN 1 AND 300),
  applied_revision int,
  applied_at timestamptz,
  applied_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((policy_id IS NULL) = (policy_name IS NULL))
);
ALTER TABLE public.mdm_restriction_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mdm_restriction_profiles FROM anon, authenticated;

-- Chaves aceitas (payload com.apple.applicationaccess). Igual a src/lib/mdm-restrictions.ts.
CREATE OR REPLACE FUNCTION public.mdm_restriction_keys() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT ARRAY[
    'allowEraseContentAndSettings', 'allowHostPairing', 'allowUIConfigurationProfileInstallation', 'allowAccountModification',
    'allowPasscodeModification', 'allowFingerprintForUnlock', 'allowDeviceNameModification', 'forceAutomaticDateAndTime',
    'allowUSBRestrictedMode', 'allowCamera', 'allowScreenShot', 'allowWallpaperModification',
    'forceWiFiPowerOn', 'allowBluetoothModification', 'allowPersonalHotspotModification', 'allowCellularPlanModification',
    'allowESIMModification', 'allowAirDrop', 'allowVPNCreation', 'allowFilesNetworkDriveAccess',
    'allowFilesUSBDriveAccess', 'allowPairedWatch', 'allowAppInstallation', 'allowAutomaticAppDownloads',
    'allowInAppPurchases', 'allowSystemAppRemoval', 'allowAppClips', 'allowSafari',
    'allowExplicitContent', 'allowMusicService', 'allowNews', 'allowGameCenter',
    'allowMultiplayerGaming', 'allowAddingGameCenterFriends', 'allowCloudBackup', 'allowCloudDocumentSync',
    'allowCloudPhotoLibrary', 'allowActivityContinuation', 'allowManagedAppsCloudSync', 'allowOpenFromManagedToUnmanaged',
    'allowOpenFromUnmanagedToManaged', 'allowPasswordAutoFill', 'allowPasswordSharing', 'allowPasswordProximityRequests',
    'allowAssistant', 'allowAssistantWhileLocked', 'allowDictation', 'allowDefinitionLookup',
    'allowAutoCorrection', 'allowPredictiveKeyboard', 'allowKeyboardShortcuts', 'allowNotificationsModification',
    'forceDelayedSoftwareUpdates', 'forceLimitAdTracking'
  ]::text[] $$;

CREATE OR REPLACE FUNCTION public.mdm_restrictions_json(_p public.mdm_restriction_profiles) RETURNS jsonb
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object('keys', to_jsonb(_p.keys), 'update_delay_days', _p.update_delay_days, 'revision', _p.revision,
    'profile_uuid', _p.profile_uuid, 'payload_uuid', _p.payload_uuid, 'policy_id', _p.policy_id, 'policy_name', _p.policy_name,
    'applied_revision', _p.applied_revision, 'applied_at', _p.applied_at, 'updated_at', _p.updated_at) $$;

-- Configuração atual (null = nunca salva).
CREATE OR REPLACE FUNCTION public.mdm_restrictions_get(_store_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_restriction_profiles;
BEGIN
  IF NOT public.mdm_is_complimentary(_store_id) THEN RAISE EXCEPTION 'Sem acesso às restrições do MDM desta loja.'; END IF;
  SELECT * INTO p FROM mdm_restriction_profiles WHERE store_id = _store_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN public.mdm_restrictions_json(p);
END $$;

-- Salvar a escolha. _revision = versão que a tela mostrava (0 = nunca salva); outra versão no banco recusa.
CREATE OR REPLACE FUNCTION public.mdm_restrictions_save(_store_id uuid, _keys text[], _update_delay_days int, _revision int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_restriction_profiles; _k text[]; _changed text[];
BEGIN
  IF NOT public.mdm_is_complimentary(_store_id) THEN RAISE EXCEPTION 'Sem acesso às restrições do MDM desta loja.'; END IF;
  IF _keys IS NULL OR array_position(_keys, NULL) IS NOT NULL OR NOT (_keys <@ public.mdm_restriction_keys()) THEN
    RAISE EXCEPTION 'Restrição desconhecida.';
  END IF;
  IF _update_delay_days IS NULL OR _update_delay_days NOT BETWEEN 1 AND 90 THEN RAISE EXCEPTION 'O prazo das atualizações vai de 1 a 90 dias.'; END IF;
  SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') INTO _k FROM unnest(_keys) x;
  INSERT INTO mdm_restriction_profiles (store_id) VALUES (_store_id) ON CONFLICT (store_id) DO NOTHING;
  SELECT * INTO p FROM mdm_restriction_profiles WHERE store_id = _store_id FOR UPDATE;
  IF p.revision <> coalesce(_revision, -1) THEN
    RAISE EXCEPTION 'As restrições foram alteradas em outra tela. Abra de novo para ver a versão atual.';
  END IF;
  IF p.keys = _k AND p.update_delay_days = _update_delay_days THEN RETURN public.mdm_restrictions_json(p); END IF;
  SELECT coalesce(array_agg(x ORDER BY x), '{}') INTO _changed FROM (
    (SELECT unnest(p.keys) EXCEPT SELECT unnest(_k)) UNION (SELECT unnest(_k) EXCEPT SELECT unnest(p.keys))
    UNION SELECT 'enforcedSoftwareUpdateDelay' WHERE p.update_delay_days <> _update_delay_days) d(x);
  UPDATE mdm_restriction_profiles SET keys = _k, update_delay_days = _update_delay_days, revision = p.revision + 1, updated_at = now()
  WHERE store_id = _store_id RETURNING * INTO p;
  PERFORM public.mdm_log(_store_id, 'restricoes_salvas', 'loja', _store_id, _changed, NULL);
  RETURN public.mdm_restrictions_json(p);
END $$;

-- Política iOS escolhida (o servidor já conferiu na API da NinjaOne). Trocar de política zera o "aplicado".
CREATE OR REPLACE FUNCTION public.mdm_restrictions_set_policy(_store_id uuid, _policy_id bigint, _policy_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_restriction_profiles; _n text := left(btrim(coalesce(_policy_name, '')), 300);
BEGIN
  IF NOT public.mdm_is_complimentary(_store_id) THEN RAISE EXCEPTION 'Sem acesso às restrições do MDM desta loja.'; END IF;
  IF _policy_id IS NULL OR _policy_id <= 0 OR _n = '' THEN RAISE EXCEPTION 'Política inválida.'; END IF;
  IF public.mdm_ninjaone_link_get(_store_id) IS NULL THEN RAISE EXCEPTION 'Vincule uma organização da NinjaOne antes de escolher a política.'; END IF;
  INSERT INTO mdm_restriction_profiles (store_id) VALUES (_store_id) ON CONFLICT (store_id) DO NOTHING;
  SELECT * INTO p FROM mdm_restriction_profiles WHERE store_id = _store_id FOR UPDATE;
  IF p.policy_id IS DISTINCT FROM _policy_id THEN
    UPDATE mdm_restriction_profiles SET policy_id = _policy_id, policy_name = _n, applied_revision = NULL, applied_at = NULL,
      applied_by = NULL, updated_at = now() WHERE store_id = _store_id RETURNING * INTO p;
    PERFORM public.mdm_log(_store_id, 'restricoes_politica', 'loja', _store_id, ARRAY['policy_id'], NULL);
  END IF;
  RETURN public.mdm_restrictions_json(p);
END $$;

-- A pessoa informa que colou esta versão na política da NinjaOne.
CREATE OR REPLACE FUNCTION public.mdm_restrictions_confirm(_store_id uuid, _revision int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_restriction_profiles;
BEGIN
  IF NOT public.mdm_is_complimentary(_store_id) THEN RAISE EXCEPTION 'Sem acesso às restrições do MDM desta loja.'; END IF;
  SELECT * INTO p FROM mdm_restriction_profiles WHERE store_id = _store_id FOR UPDATE;
  IF NOT FOUND OR p.revision = 0 THEN RAISE EXCEPTION 'Salve as restrições antes de confirmar.'; END IF;
  IF p.policy_id IS NULL THEN RAISE EXCEPTION 'Escolha a política da NinjaOne antes de confirmar.'; END IF;
  IF p.revision IS DISTINCT FROM _revision THEN
    RAISE EXCEPTION 'As restrições foram alteradas em outra tela. Abra de novo para ver a versão atual.';
  END IF;
  IF p.applied_revision IS DISTINCT FROM p.revision THEN
    UPDATE mdm_restriction_profiles SET applied_revision = p.revision, applied_at = now(), applied_by = auth.uid()
    WHERE store_id = _store_id RETURNING * INTO p;
    PERFORM public.mdm_log(_store_id, 'restricoes_aplicadas', 'loja', _store_id, '{}', NULL);
  END IF;
  RETURN public.mdm_restrictions_json(p);
END $$;

REVOKE ALL ON FUNCTION public.mdm_restriction_keys(), public.mdm_restrictions_json(public.mdm_restriction_profiles),
  public.mdm_restrictions_get(uuid), public.mdm_restrictions_save(uuid, text[], int, int),
  public.mdm_restrictions_set_policy(uuid, bigint, text), public.mdm_restrictions_confirm(uuid, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdm_restrictions_get(uuid), public.mdm_restrictions_save(uuid, text[], int, int),
  public.mdm_restrictions_set_policy(uuid, bigint, text), public.mdm_restrictions_confirm(uuid, int) TO authenticated;
