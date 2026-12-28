-- NFC-e (modelo 65) por loja: configuração do emitente, credenciais cifradas, regras fiscais por tipo de produto,
-- documentos, eventos (emissão, consulta, webhook, cancelamento) e envios por canal.
-- Regras:
--  * Cada loja tem o próprio emitente e as próprias credenciais; nada é herdado de outra loja nem há padrão global.
--  * Leitura: has_store_permission register_sales OU view_contracts (fiscal_can_view). Nenhuma escrita pelo cliente.
--  * Configuração (dados do emitente, regras fiscais): só o proprietário, por RPC, com auditoria.
--  * Credenciais (token do provedor, certificado A1 e senha, CSC): cifradas no servidor (FISCAL_ENCRYPTION_KEY) e
--    gravadas só pelo service_role em fiscal_credentials, sem políticas; a tela só vê fiscal_credential_status.
--  * Documentos/eventos/envios: escritos só pelo service_role (servidor), que confere a permissão do usuário antes.
--    Idempotência por client_token; uma nota ativa por venda (índice único parcial); o status nunca regride
--    (fiscal_status_rank); eventos repetidos são ignorados por event_key.
--  * Emitir, cancelar ou enviar uma nota NUNCA mexe em vendas, estoque ou financeiro (só um SELECT ... FOR UPDATE
--    na venda, para serializar emissões concorrentes).

CREATE OR REPLACE FUNCTION public.fiscal_can_view(_store uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.has_store_permission(_store, 'register_sales') OR public.has_store_permission(_store, 'view_contracts');
$$;
REVOKE ALL ON FUNCTION public.fiscal_can_view(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fiscal_can_view(uuid) TO authenticated, service_role;

-- 1. Emitente e preferências -------------------------------------------------------------------------------------
CREATE TABLE public.fiscal_settings (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  legal_name text, trade_name text, cnpj text, ie text,
  crt smallint CHECK (crt IN (1, 2, 3, 4)),
  street text, street_number text, complement text, district text, city text,
  city_ibge text CHECK (city_ibge IS NULL OR city_ibge ~ '^\d{7}$'),
  uf text CHECK (uf IS NULL OR uf ~ '^[A-Z]{2}$'),
  cep text, phone text,
  provider text,
  environment text NOT NULL DEFAULT 'homologacao' CHECK (environment IN ('homologacao', 'producao')),
  serie integer NOT NULL DEFAULT 1 CHECK (serie BETWEEN 0 AND 999),
  consumer_id_threshold numeric(12,2) CHECK (consumer_id_threshold IS NULL OR consumer_id_threshold >= 0),
  cancel_window_minutes integer NOT NULL DEFAULT 30 CHECK (cancel_window_minutes BETWEEN 1 AND 30),
  pix_tpag text CHECK (pix_tpag IN ('17', '20')),
  auto_send_whatsapp boolean NOT NULL DEFAULT false,
  auto_send_email boolean NOT NULL DEFAULT false,
  whatsapp_template_name text,
  whatsapp_template_lang text NOT NULL DEFAULT 'pt_BR',
  homolog_recipients text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
ALTER TABLE public.fiscal_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "fiscal settings read" ON public.fiscal_settings FOR SELECT TO authenticated USING (public.fiscal_can_view(store_id));

-- 2. Credenciais: segredo cifrado (sem políticas) + situação legível ------------------------------------------------
CREATE TABLE public.fiscal_credentials (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('homologacao', 'producao')),
  token_enc text, certificate_enc text, certificate_password_enc text, csc_enc text, webhook_secret_enc text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, environment)
);
ALTER TABLE public.fiscal_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fiscal_credentials FROM anon, authenticated;

CREATE TABLE public.fiscal_credential_status (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('homologacao', 'producao')),
  has_token boolean NOT NULL DEFAULT false, token_last4 text,
  has_certificate boolean NOT NULL DEFAULT false, certificate_valid_until date, certificate_subject text,
  has_csc boolean NOT NULL DEFAULT false, csc_id text,
  has_webhook_secret boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  PRIMARY KEY (store_id, environment)
);
ALTER TABLE public.fiscal_credential_status ENABLE ROW LEVEL SECURITY;
CREATE POLICY "fiscal credential status read" ON public.fiscal_credential_status FOR SELECT TO authenticated USING (public.fiscal_can_view(store_id));

-- 3. Dados fiscais dos produtos ------------------------------------------------------------------------------------
CREATE TABLE public.fiscal_item_rules (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('aparelho_novo', 'aparelho_seminovo', 'acessorio')),
  ncm text, cest text, origem smallint CHECK (origem BETWEEN 0 AND 8), cfop text, cst_icms text,
  icms_aliquota numeric(5,2) CHECK (icms_aliquota IS NULL OR icms_aliquota BETWEEN 0 AND 100),
  pis_cst text, cofins_cst text, ibscbs_cst text, ibscbs_class text,
  unidade text NOT NULL DEFAULT 'UN', gtin text,
  validated_by uuid, validated_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  PRIMARY KEY (store_id, kind)
);
ALTER TABLE public.fiscal_item_rules ENABLE ROW LEVEL SECURITY;
CREATE POLICY "fiscal rules read" ON public.fiscal_item_rules FOR SELECT TO authenticated USING (public.fiscal_can_view(store_id));

CREATE TABLE public.accessory_fiscal (
  accessory_id uuid PRIMARY KEY REFERENCES public.accessories(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  ncm text, cest text, origem smallint CHECK (origem BETWEEN 0 AND 8), cfop text, cst_icms text,
  icms_aliquota numeric(5,2) CHECK (icms_aliquota IS NULL OR icms_aliquota BETWEEN 0 AND 100),
  gtin text, unidade text,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid
);
ALTER TABLE public.accessory_fiscal ENABLE ROW LEVEL SECURITY;
CREATE POLICY "accessory fiscal read" ON public.accessory_fiscal FOR SELECT TO authenticated USING (public.fiscal_can_view(store_id));

-- 4. Documentos, eventos, envios e links ------------------------------------------------------------------------------
CREATE TABLE public.fiscal_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  sale_id uuid NOT NULL REFERENCES public.sales(id),
  model smallint NOT NULL DEFAULT 65 CHECK (model = 65),
  environment text NOT NULL CHECK (environment IN ('homologacao', 'producao')),
  provider text NOT NULL,
  status text NOT NULL DEFAULT 'em_validacao'
    CHECK (status IN ('em_validacao', 'processando', 'aguardando_consulta', 'autorizada', 'rejeitada', 'denegada', 'cancelada')),
  serie integer, numero bigint, chave text CHECK (chave IS NULL OR chave ~ '^\d{44}$'), protocolo text,
  status_code text, status_message text, authorized_at timestamptz,
  cancel_status text CHECK (cancel_status IN ('processando', 'rejeitado', 'concluido')),
  cancel_reason text, cancel_code text, cancel_message text, cancel_protocol text,
  cancel_requested_by uuid, cancelled_at timestamptz,
  snapshot jsonb NOT NULL,
  total numeric(12,2) NOT NULL,
  consumer_name text, consumer_doc_masked text,
  xml_path text, danfe_path text, qrcode_url text,
  attempts integer NOT NULL DEFAULT 0, next_check_at timestamptz, last_checked_at timestamptz,
  client_token text NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, client_token)
);
CREATE UNIQUE INDEX fiscal_documents_one_active ON public.fiscal_documents (sale_id)
  WHERE status IN ('em_validacao', 'processando', 'aguardando_consulta', 'autorizada');
CREATE UNIQUE INDEX fiscal_documents_chave ON public.fiscal_documents (chave) WHERE chave IS NOT NULL;
CREATE INDEX fiscal_documents_store_created ON public.fiscal_documents (store_id, created_at DESC);
ALTER TABLE public.fiscal_documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY "fiscal documents read" ON public.fiscal_documents FOR SELECT TO authenticated USING (public.fiscal_can_view(store_id));

CREATE TABLE public.fiscal_events (
  id bigserial PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES public.fiscal_documents(id) ON DELETE CASCADE,
  store_id uuid NOT NULL,
  kind text NOT NULL,
  status_code text, message text, detail jsonb,
  event_key text,
  applied boolean NOT NULL DEFAULT true,
  actor uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX fiscal_events_key ON public.fiscal_events (document_id, event_key) WHERE event_key IS NOT NULL;
CREATE INDEX fiscal_events_doc ON public.fiscal_events (document_id, created_at);
ALTER TABLE public.fiscal_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "fiscal events read" ON public.fiscal_events FOR SELECT TO authenticated USING (public.fiscal_can_view(store_id));

CREATE TABLE public.fiscal_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.fiscal_documents(id) ON DELETE CASCADE,
  store_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('whatsapp', 'email')),
  recipient_masked text NOT NULL,
  status text NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'processando', 'aceito', 'entregue', 'falhou')),
  message_id uuid REFERENCES public.messages(id) ON DELETE SET NULL,
  provider_message_id text,
  error text,
  automatic boolean NOT NULL DEFAULT false,
  client_token text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, client_token)
);
CREATE INDEX fiscal_deliveries_doc ON public.fiscal_deliveries (document_id, created_at);
CREATE INDEX fiscal_deliveries_message ON public.fiscal_deliveries (message_id) WHERE message_id IS NOT NULL;
ALTER TABLE public.fiscal_deliveries ENABLE ROW LEVEL SECURITY;
CREATE POLICY "fiscal deliveries read" ON public.fiscal_deliveries FOR SELECT TO authenticated USING (public.fiscal_can_view(store_id));

-- Link seguro enviado ao cliente: só o hash do token, com validade; lido apenas pelo servidor.
CREATE TABLE public.fiscal_links (
  token_hash text PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES public.fiscal_documents(id) ON DELETE CASCADE,
  store_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.fiscal_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fiscal_links FROM anon, authenticated;

-- Privilégios explícitos (o banco não concede nada por padrão a tabelas novas). Escrita: só service_role.
GRANT ALL ON public.fiscal_settings, public.fiscal_credentials, public.fiscal_credential_status, public.fiscal_item_rules,
  public.accessory_fiscal, public.fiscal_documents, public.fiscal_events, public.fiscal_deliveries, public.fiscal_links TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.fiscal_events_id_seq TO service_role;
GRANT SELECT ON public.fiscal_settings, public.fiscal_credential_status, public.fiscal_item_rules, public.accessory_fiscal,
  public.fiscal_documents, public.fiscal_events, public.fiscal_deliveries TO authenticated;

-- 5. Arquivos (XML autorizado e DANFE do provedor): bucket privado, gravado só pelo servidor -----------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('fiscal-docs', 'fiscal-docs', false, 5242880, ARRAY['application/xml', 'text/xml', 'application/pdf'])
ON CONFLICT (id) DO NOTHING;
CREATE POLICY "fiscal docs read" ON storage.objects FOR SELECT TO authenticated USING (
  bucket_id = 'fiscal-docs' AND public.fiscal_can_view(public.safe_uuid((storage.foldername(name))[1]))
);

-- 6. Configuração (proprietário) ----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fiscal_settings_save(_store uuid, _s jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_store_owner(_store) THEN RAISE EXCEPTION 'Somente o proprietário altera a configuração fiscal.'; END IF;
  INSERT INTO fiscal_settings AS f (store_id, legal_name, trade_name, cnpj, ie, crt, street, street_number, complement, district, city,
    city_ibge, uf, cep, phone, provider, environment, serie, consumer_id_threshold, cancel_window_minutes, pix_tpag,
    auto_send_whatsapp, auto_send_email, whatsapp_template_name, whatsapp_template_lang, homolog_recipients, updated_at, updated_by)
  VALUES (_store,
    nullif(trim(_s->>'legal_name'), ''), nullif(trim(_s->>'trade_name'), ''),
    nullif(regexp_replace(coalesce(_s->>'cnpj', ''), '\D', '', 'g'), ''), nullif(upper(trim(_s->>'ie')), ''),
    (_s->>'crt')::smallint,
    nullif(trim(_s->>'street'), ''), nullif(trim(_s->>'street_number'), ''), nullif(trim(_s->>'complement'), ''),
    nullif(trim(_s->>'district'), ''), nullif(trim(_s->>'city'), ''),
    nullif(regexp_replace(coalesce(_s->>'city_ibge', ''), '\D', '', 'g'), ''), nullif(upper(trim(_s->>'uf')), ''),
    nullif(regexp_replace(coalesce(_s->>'cep', ''), '\D', '', 'g'), ''), nullif(regexp_replace(coalesce(_s->>'phone', ''), '\D', '', 'g'), ''),
    nullif(trim(_s->>'provider'), ''), coalesce(_s->>'environment', 'homologacao'), coalesce((_s->>'serie')::int, 1),
    nullif(_s->>'consumer_id_threshold', '')::numeric, coalesce((_s->>'cancel_window_minutes')::int, 30), nullif(_s->>'pix_tpag', ''),
    coalesce((_s->>'auto_send_whatsapp')::boolean, false), coalesce((_s->>'auto_send_email')::boolean, false),
    nullif(trim(_s->>'whatsapp_template_name'), ''), coalesce(nullif(trim(_s->>'whatsapp_template_lang'), ''), 'pt_BR'),
    coalesce(ARRAY(SELECT trim(x) FROM jsonb_array_elements_text(coalesce(_s->'homolog_recipients', '[]'::jsonb)) x WHERE trim(x) <> '' LIMIT 10), '{}'),
    now(), auth.uid())
  ON CONFLICT (store_id) DO UPDATE SET
    legal_name = EXCLUDED.legal_name, trade_name = EXCLUDED.trade_name, cnpj = EXCLUDED.cnpj, ie = EXCLUDED.ie, crt = EXCLUDED.crt,
    street = EXCLUDED.street, street_number = EXCLUDED.street_number, complement = EXCLUDED.complement, district = EXCLUDED.district,
    city = EXCLUDED.city, city_ibge = EXCLUDED.city_ibge, uf = EXCLUDED.uf, cep = EXCLUDED.cep, phone = EXCLUDED.phone,
    provider = EXCLUDED.provider, environment = EXCLUDED.environment, serie = EXCLUDED.serie,
    consumer_id_threshold = EXCLUDED.consumer_id_threshold, cancel_window_minutes = EXCLUDED.cancel_window_minutes,
    pix_tpag = EXCLUDED.pix_tpag, auto_send_whatsapp = EXCLUDED.auto_send_whatsapp, auto_send_email = EXCLUDED.auto_send_email,
    whatsapp_template_name = EXCLUDED.whatsapp_template_name, whatsapp_template_lang = EXCLUDED.whatsapp_template_lang,
    homolog_recipients = EXCLUDED.homolog_recipients, updated_at = now(), updated_by = auth.uid();
  INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (_store, auth.uid(), 'fiscal_config_alterada', 'fiscal_settings', _store);
END $$;
REVOKE ALL ON FUNCTION public.fiscal_settings_save(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fiscal_settings_save(uuid, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.fiscal_rule_save(_store uuid, _kind text, _r jsonb, _validated boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_store_owner(_store) THEN RAISE EXCEPTION 'Somente o proprietário altera as regras fiscais.'; END IF;
  INSERT INTO fiscal_item_rules AS r (store_id, kind, ncm, cest, origem, cfop, cst_icms, icms_aliquota, pis_cst, cofins_cst,
    ibscbs_cst, ibscbs_class, unidade, gtin, validated_by, validated_at, updated_at, updated_by)
  VALUES (_store, _kind,
    nullif(regexp_replace(coalesce(_r->>'ncm', ''), '\D', '', 'g'), ''), nullif(regexp_replace(coalesce(_r->>'cest', ''), '\D', '', 'g'), ''),
    nullif(_r->>'origem', '')::smallint, nullif(regexp_replace(coalesce(_r->>'cfop', ''), '\D', '', 'g'), ''),
    nullif(trim(_r->>'cst_icms'), ''), nullif(_r->>'icms_aliquota', '')::numeric,
    nullif(trim(_r->>'pis_cst'), ''), nullif(trim(_r->>'cofins_cst'), ''),
    nullif(trim(_r->>'ibscbs_cst'), ''), nullif(trim(_r->>'ibscbs_class'), ''),
    coalesce(nullif(upper(trim(_r->>'unidade')), ''), 'UN'), nullif(trim(_r->>'gtin'), ''),
    CASE WHEN _validated THEN auth.uid() END, CASE WHEN _validated THEN now() END, now(), auth.uid())
  ON CONFLICT (store_id, kind) DO UPDATE SET
    ncm = EXCLUDED.ncm, cest = EXCLUDED.cest, origem = EXCLUDED.origem, cfop = EXCLUDED.cfop, cst_icms = EXCLUDED.cst_icms,
    icms_aliquota = EXCLUDED.icms_aliquota, pis_cst = EXCLUDED.pis_cst, cofins_cst = EXCLUDED.cofins_cst,
    ibscbs_cst = EXCLUDED.ibscbs_cst, ibscbs_class = EXCLUDED.ibscbs_class, unidade = EXCLUDED.unidade, gtin = EXCLUDED.gtin,
    validated_by = EXCLUDED.validated_by, validated_at = EXCLUDED.validated_at, updated_at = now(), updated_by = auth.uid();
  INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (_store, auth.uid(), 'fiscal_regra_' || _kind, 'fiscal_item_rules', _store);
END $$;
REVOKE ALL ON FUNCTION public.fiscal_rule_save(uuid, text, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fiscal_rule_save(uuid, text, jsonb, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.accessory_fiscal_save(_store uuid, _accessory uuid, _r jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_store_owner(_store) THEN RAISE EXCEPTION 'Somente o proprietário altera as regras fiscais.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM accessories WHERE id = _accessory AND store_id = _store) THEN RAISE EXCEPTION 'Produto não encontrado nesta loja.'; END IF;
  IF _r IS NULL THEN
    DELETE FROM accessory_fiscal WHERE accessory_id = _accessory AND store_id = _store;
  ELSE
    INSERT INTO accessory_fiscal AS a (accessory_id, store_id, ncm, cest, origem, cfop, cst_icms, icms_aliquota, gtin, unidade, updated_at, updated_by)
    VALUES (_accessory, _store,
      nullif(regexp_replace(coalesce(_r->>'ncm', ''), '\D', '', 'g'), ''), nullif(regexp_replace(coalesce(_r->>'cest', ''), '\D', '', 'g'), ''),
      nullif(_r->>'origem', '')::smallint, nullif(regexp_replace(coalesce(_r->>'cfop', ''), '\D', '', 'g'), ''),
      nullif(trim(_r->>'cst_icms'), ''), nullif(_r->>'icms_aliquota', '')::numeric, nullif(trim(_r->>'gtin'), ''),
      nullif(upper(trim(_r->>'unidade')), ''), now(), auth.uid())
    ON CONFLICT (accessory_id) DO UPDATE SET ncm = EXCLUDED.ncm, cest = EXCLUDED.cest, origem = EXCLUDED.origem, cfop = EXCLUDED.cfop,
      cst_icms = EXCLUDED.cst_icms, icms_aliquota = EXCLUDED.icms_aliquota, gtin = EXCLUDED.gtin, unidade = EXCLUDED.unidade,
      updated_at = now(), updated_by = auth.uid();
  END IF;
  INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (_store, auth.uid(), 'fiscal_regra_produto', 'accessories', _accessory);
END $$;
REVOKE ALL ON FUNCTION public.accessory_fiscal_save(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accessory_fiscal_save(uuid, uuid, jsonb) TO authenticated;

-- 7. Máquina de estados (só service_role: o servidor confere a permissão do usuário antes) ---------------------------
CREATE OR REPLACE FUNCTION public.fiscal_status_rank(_s text) RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE _s WHEN 'em_validacao' THEN 0 WHEN 'processando' THEN 1 WHEN 'aguardando_consulta' THEN 1 WHEN 'rejeitada' THEN 2
    WHEN 'autorizada' THEN 4 WHEN 'denegada' THEN 5 WHEN 'cancelada' THEN 5 END;
$$;
CREATE OR REPLACE FUNCTION public.fiscal_delivery_rank(_s text) RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE _s WHEN 'pendente' THEN 0 WHEN 'processando' THEN 1 WHEN 'aceito' THEN 2 WHEN 'falhou' THEN 2.5 WHEN 'entregue' THEN 3 END;
$$;

CREATE OR REPLACE FUNCTION public.fiscal_document_start(
  _store uuid, _sale uuid, _actor uuid, _token text, _environment text, _provider text, _serie integer,
  _snapshot jsonb, _total numeric, _consumer_name text, _consumer_doc_masked text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s record; d fiscal_documents;
BEGIN
  SELECT id, status INTO s FROM sales WHERE id = _sale AND store_id = _store FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Venda não encontrada nesta loja.'; END IF;
  SELECT * INTO d FROM fiscal_documents WHERE store_id = _store AND client_token = _token;
  IF FOUND THEN RETURN jsonb_build_object('created', false, 'document', to_jsonb(d)); END IF;
  SELECT * INTO d FROM fiscal_documents WHERE sale_id = _sale AND status IN ('em_validacao', 'processando', 'aguardando_consulta', 'autorizada');
  IF FOUND THEN RETURN jsonb_build_object('created', false, 'document', to_jsonb(d)); END IF;
  IF s.status <> 'concluida' THEN RAISE EXCEPTION 'Só vendas concluídas podem ter NFC-e.'; END IF;
  IF (SELECT count(*) FROM fiscal_documents WHERE store_id = _store AND created_at > now() - interval '1 minute') >= 20 THEN
    RAISE EXCEPTION 'Muitas emissões em sequência. Aguarde um minuto.';
  END IF;
  INSERT INTO fiscal_documents (store_id, sale_id, environment, provider, serie, snapshot, total, consumer_name, consumer_doc_masked, client_token, created_by)
  VALUES (_store, _sale, _environment, _provider, _serie, _snapshot, _total, _consumer_name, _consumer_doc_masked, _token, _actor)
  RETURNING * INTO d;
  INSERT INTO fiscal_events (document_id, store_id, kind, message, actor) VALUES (d.id, _store, 'emissao_solicitada', 'Emissão solicitada.', _actor);
  INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (_store, _actor, 'nfce_emitir', 'fiscal_documents', d.id);
  RETURN jsonb_build_object('created', true, 'document', to_jsonb(d));
END $$;

-- Aplica o resultado do provedor (resposta, consulta ou webhook). Repetido (event_key) → 'duplicado'; regressão → 'ignorado'.
CREATE OR REPLACE FUNCTION public.fiscal_document_apply(
  _doc uuid, _status text, _fields jsonb, _event_kind text, _event_key text, _event jsonb
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d fiscal_documents; ok boolean; cs text := _fields->>'cancel_status';
BEGIN
  SELECT * INTO d FROM fiscal_documents WHERE id = _doc FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nota não encontrada.'; END IF;
  IF _event_key IS NOT NULL AND EXISTS (SELECT 1 FROM fiscal_events WHERE document_id = _doc AND event_key = _event_key) THEN
    RETURN 'duplicado';
  END IF;
  ok := _status IS NULL OR _status = d.status
     OR (fiscal_status_rank(d.status) < 5 AND fiscal_status_rank(_status) >= fiscal_status_rank(d.status));
  -- Cancelamento: só sobre nota autorizada; concluído é final.
  IF cs IS NOT NULL AND (d.cancel_status = 'concluido' OR coalesce(_status, d.status) NOT IN ('autorizada', 'cancelada')) THEN ok := false; END IF;
  IF ok THEN
    UPDATE fiscal_documents SET
      status = coalesce(_status, status),
      serie = coalesce((_fields->>'serie')::int, serie),
      numero = coalesce((_fields->>'numero')::bigint, numero),
      chave = coalesce(_fields->>'chave', chave),
      protocolo = coalesce(_fields->>'protocolo', protocolo),
      status_code = CASE WHEN _fields ? 'status_code' THEN _fields->>'status_code' ELSE status_code END,
      status_message = CASE WHEN _fields ? 'status_message' THEN _fields->>'status_message' ELSE status_message END,
      authorized_at = coalesce(authorized_at, (_fields->>'authorized_at')::timestamptz),
      qrcode_url = coalesce(_fields->>'qrcode_url', qrcode_url),
      xml_path = coalesce(_fields->>'xml_path', xml_path),
      danfe_path = coalesce(_fields->>'danfe_path', danfe_path),
      cancel_status = CASE WHEN _status = 'cancelada' THEN 'concluido' ELSE coalesce(cs, cancel_status) END,
      cancel_code = coalesce(_fields->>'cancel_code', cancel_code),
      cancel_message = coalesce(_fields->>'cancel_message', cancel_message),
      cancel_protocol = coalesce(_fields->>'cancel_protocol', cancel_protocol),
      cancelled_at = CASE WHEN _status = 'cancelada' THEN coalesce(cancelled_at, (_fields->>'cancelled_at')::timestamptz, now()) ELSE cancelled_at END,
      attempts = coalesce((_fields->>'attempts')::int, attempts),
      next_check_at = CASE WHEN _fields ? 'next_check_at' THEN (_fields->>'next_check_at')::timestamptz ELSE next_check_at END,
      last_checked_at = coalesce((_fields->>'last_checked_at')::timestamptz, last_checked_at),
      updated_at = now()
    WHERE id = _doc;
  END IF;
  INSERT INTO fiscal_events (document_id, store_id, kind, status_code, message, detail, event_key, applied, actor)
  VALUES (_doc, d.store_id, _event_kind, coalesce(_fields->>'cancel_code', _fields->>'status_code'),
    coalesce(_fields->>'cancel_message', _fields->>'status_message'), _event, _event_key, ok, nullif(_event->>'actor', '')::uuid);
  RETURN CASE WHEN ok THEN 'aplicado' ELSE 'ignorado' END;
END $$;

CREATE OR REPLACE FUNCTION public.fiscal_cancel_start(_doc uuid, _store uuid, _actor uuid, _reason text) RETURNS fiscal_documents
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d fiscal_documents; win integer;
BEGIN
  SELECT * INTO d FROM fiscal_documents WHERE id = _doc AND store_id = _store FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nota não encontrada nesta loja.'; END IF;
  IF d.status <> 'autorizada' THEN RAISE EXCEPTION 'Só notas autorizadas podem ser canceladas.'; END IF;
  IF d.cancel_status = 'processando' THEN RETURN d; END IF;
  -- Justificativa do evento de cancelamento: 15 a 255 caracteres.
  IF length(trim(coalesce(_reason, ''))) NOT BETWEEN 15 AND 255 THEN RAISE EXCEPTION 'Informe a justificativa do cancelamento (15 a 255 caracteres).'; END IF;
  SELECT cancel_window_minutes INTO win FROM fiscal_settings WHERE store_id = _store;
  IF d.authorized_at IS NULL OR now() > d.authorized_at + make_interval(mins => coalesce(win, 30)) THEN
    RAISE EXCEPTION 'Prazo de cancelamento encerrado (% min após a autorização). Siga o procedimento da Sefaz da sua UF (cancelamento extemporâneo ou por substituição).', coalesce(win, 30);
  END IF;
  UPDATE fiscal_documents SET cancel_status = 'processando', cancel_reason = trim(_reason), cancel_requested_by = _actor,
    cancel_code = NULL, cancel_message = NULL, updated_at = now()
  WHERE id = _doc RETURNING * INTO d;
  INSERT INTO fiscal_events (document_id, store_id, kind, message, actor) VALUES (_doc, _store, 'cancelamento_solicitado', trim(_reason), _actor);
  INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (_store, _actor, 'nfce_cancelar', 'fiscal_documents', _doc);
  RETURN d;
END $$;

CREATE OR REPLACE FUNCTION public.fiscal_delivery_start(
  _doc uuid, _store uuid, _actor uuid, _channel text, _recipient_masked text, _token text, _automatic boolean
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d fiscal_documents; v fiscal_deliveries;
BEGIN
  SELECT * INTO v FROM fiscal_deliveries WHERE store_id = _store AND client_token = _token;
  IF FOUND THEN RETURN jsonb_build_object('created', false, 'delivery', to_jsonb(v)); END IF;
  SELECT * INTO d FROM fiscal_documents WHERE id = _doc AND store_id = _store FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nota não encontrada nesta loja.'; END IF;
  IF d.status <> 'autorizada' THEN RAISE EXCEPTION 'Só notas autorizadas podem ser enviadas ao cliente.'; END IF;
  IF (SELECT count(*) FROM fiscal_deliveries WHERE document_id = _doc AND created_at > now() - interval '1 hour') >= 10 THEN
    RAISE EXCEPTION 'Muitos envios desta nota na última hora. Aguarde antes de reenviar.';
  END IF;
  INSERT INTO fiscal_deliveries (document_id, store_id, channel, recipient_masked, client_token, created_by, automatic)
  VALUES (_doc, _store, _channel, _recipient_masked, _token, _actor, coalesce(_automatic, false)) RETURNING * INTO v;
  INSERT INTO fiscal_events (document_id, store_id, kind, message, actor)
  VALUES (_doc, _store, 'envio_' || _channel, 'Envio para ' || _recipient_masked || CASE WHEN _automatic THEN ' (automático)' ELSE '' END, _actor);
  INSERT INTO audit_log (store_id, actor, action, entity, entity_id) VALUES (_store, _actor, 'nfce_enviar_' || _channel, 'fiscal_documents', _doc);
  RETURN jsonb_build_object('created', true, 'delivery', to_jsonb(v));
END $$;

CREATE OR REPLACE FUNCTION public.fiscal_delivery_apply(_delivery uuid, _status text, _message_id uuid, _provider_message_id text, _error text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v fiscal_deliveries;
BEGIN
  SELECT * INTO v FROM fiscal_deliveries WHERE id = _delivery FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Envio não encontrado.'; END IF;
  IF _status <> v.status AND fiscal_delivery_rank(_status) <= fiscal_delivery_rank(v.status) THEN RETURN 'ignorado'; END IF;
  UPDATE fiscal_deliveries SET status = _status, message_id = coalesce(_message_id, message_id),
    provider_message_id = coalesce(_provider_message_id, provider_message_id), error = CASE WHEN _status = 'falhou' THEN _error ELSE error END,
    updated_at = now()
  WHERE id = _delivery;
  RETURN 'aplicado';
END $$;

-- Estado do WhatsApp (messages.status, recalculado por wa_apply_statuses) → envio da nota. "Entregue" só com confirmação.
CREATE OR REPLACE FUNCTION public.fiscal_delivery_from_message() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE st text;
BEGIN
  st := CASE NEW.status WHEN 'delivered' THEN 'entregue' WHEN 'read' THEN 'entregue' WHEN 'sent' THEN 'aceito' WHEN 'accepted' THEN 'aceito'
    WHEN 'failed' THEN 'falhou' ELSE 'processando' END;
  UPDATE fiscal_deliveries SET status = st, error = CASE WHEN st = 'falhou' THEN left(NEW.error, 300) ELSE error END, updated_at = now()
  WHERE message_id = NEW.id AND status <> st AND fiscal_delivery_rank(st) > fiscal_delivery_rank(status);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'fiscal_delivery_from_message: %', SQLERRM;
  RETURN NULL;
END $$;
CREATE TRIGGER fiscal_delivery_from_message AFTER UPDATE OF status ON public.messages
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION public.fiscal_delivery_from_message();

REVOKE ALL ON FUNCTION public.fiscal_document_start(uuid, uuid, uuid, text, text, text, integer, jsonb, numeric, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fiscal_document_apply(uuid, text, jsonb, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fiscal_cancel_start(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fiscal_delivery_start(uuid, uuid, uuid, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fiscal_delivery_apply(uuid, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fiscal_delivery_from_message() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fiscal_document_start(uuid, uuid, uuid, text, text, text, integer, jsonb, numeric, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fiscal_document_apply(uuid, text, jsonb, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.fiscal_cancel_start(uuid, uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fiscal_delivery_start(uuid, uuid, uuid, text, text, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.fiscal_delivery_apply(uuid, text, uuid, text, text) TO service_role;
