-- 0051 Central Jurídica, aceite eletrônico e LGPD.
-- Só acrescenta: nenhuma tabela ou registro existente é alterado ou apagado.
--  * Documentos jurídicos com versões. Versão publicada é imutável (gatilho), e o texto publicado é o texto
--    renderizado com os dados da empresa daquele momento, para nunca mudar retroativamente.
--  * Publicar exige ação do administrador da plataforma, nota de revisão jurídica, nenhum trecho
--    "[PENDENTE" e todos os dados da empresa usados no texto preenchidos. Nada é publicado automaticamente.
--  * Aceites: só pela função legal_record_acceptances (service_role, chamada pelo servidor, que informa IP e
--    navegador). Cada registro guarda a cópia integral do texto aceito e o hash SHA-256; UPDATE, DELETE e
--    TRUNCATE são recusados por gatilho.
--  * Consentimentos opcionais separados dos aceites obrigatórios, em eventos imutáveis.
--  * Solicitações do titular (Central de Privacidade) e exportação dos dados da própria conta.

-- ============================================================ Dados da empresa (fornecedora do SaaS)
CREATE TABLE public.legal_company_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  razao_social text,
  nome_comercial text,
  cnpj text,
  endereco text,
  email_juridico text,
  email_privacidade text,
  encarregado_nome text,
  telefone_contato text,
  foro text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO public.legal_company_settings (id) VALUES (true);
GRANT SELECT ON public.legal_company_settings TO anon, authenticated;
GRANT ALL ON public.legal_company_settings TO service_role;
ALTER TABLE public.legal_company_settings ENABLE ROW LEVEL SECURITY;
-- Dados cadastrais públicos (aparecem nos documentos publicados).
CREATE POLICY "legal company public read" ON public.legal_company_settings FOR SELECT TO anon, authenticated USING (true);

-- ============================================================ Documentos e versões
CREATE TABLE public.legal_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{3,60}$'),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 160),
  summary text,
  sort_order integer NOT NULL DEFAULT 100,
  -- aceite = concordância obrigatória; ciencia = declaração de ciência (ex.: Política de Privacidade); nenhum = só consulta
  acceptance_kind text NOT NULL DEFAULT 'nenhum' CHECK (acceptance_kind IN ('aceite', 'ciencia', 'nenhum')),
  -- todos = toda conta; proprietarios = cada proprietário, por loja (contrato, pagamento, DPA)
  audience text NOT NULL DEFAULT 'todos' CHECK (audience IN ('todos', 'proprietarios')),
  current_version_id uuid,
  -- "Solicitar novo aceite": aceites anteriores a este instante deixam de valer
  reaccept_after timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.legal_document_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.legal_documents(id) ON DELETE RESTRICT,
  version_number integer NOT NULL CHECK (version_number > 0),
  status text NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho', 'publicado')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 160),
  content text NOT NULL CHECK (length(content) BETWEEN 1 AND 200000),
  change_summary text,
  -- false = mudança menor (correção de texto): quem aceitou uma versão anterior continua em dia
  requires_reacceptance boolean NOT NULL DEFAULT true,
  content_sha256 text,
  review_note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  published_by uuid,
  UNIQUE (document_id, version_number),
  CHECK (status = 'rascunho' OR (published_at IS NOT NULL AND content_sha256 IS NOT NULL AND review_note IS NOT NULL))
);
CREATE UNIQUE INDEX legal_one_draft_per_document ON public.legal_document_versions (document_id) WHERE status = 'rascunho';
ALTER TABLE public.legal_documents
  ADD CONSTRAINT legal_documents_current_version_fk FOREIGN KEY (current_version_id) REFERENCES public.legal_document_versions(id) ON DELETE RESTRICT;

-- Versão publicada: nada muda e nada é apagado. Rascunho só vira publicado com os campos de publicação.
CREATE OR REPLACE FUNCTION public.legal_versions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'publicado' THEN RAISE EXCEPTION 'Versão publicada não pode ser excluída.'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'publicado' THEN RAISE EXCEPTION 'Versão publicada não pode ser alterada. Crie uma nova versão.'; END IF;
  IF NEW.document_id <> OLD.document_id OR NEW.version_number <> OLD.version_number THEN
    RAISE EXCEPTION 'Documento e número da versão não podem ser alterados.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER legal_versions_guard BEFORE UPDATE OR DELETE ON public.legal_document_versions
  FOR EACH ROW EXECUTE FUNCTION public.legal_versions_guard();

-- A versão vigente de um documento é sempre uma versão publicada do próprio documento.
CREATE OR REPLACE FUNCTION public.legal_documents_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Documentos jurídicos não são excluídos.'; END IF;
  IF NEW.slug <> OLD.slug THEN RAISE EXCEPTION 'O endereço (slug) do documento não pode ser alterado.'; END IF;
  IF NEW.current_version_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM legal_document_versions v WHERE v.id = NEW.current_version_id AND v.document_id = NEW.id AND v.status = 'publicado'
  ) THEN RAISE EXCEPTION 'A versão vigente precisa ser uma versão publicada deste documento.'; END IF;
  IF OLD.current_version_id IS NOT NULL AND NEW.current_version_id IS NULL THEN
    RAISE EXCEPTION 'Um documento publicado não pode voltar a ficar sem versão vigente.';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER legal_documents_guard BEFORE UPDATE OR DELETE ON public.legal_documents
  FOR EACH ROW EXECUTE FUNCTION public.legal_documents_guard();

GRANT SELECT ON public.legal_documents, public.legal_document_versions TO anon, authenticated;
GRANT ALL ON public.legal_documents, public.legal_document_versions TO service_role;
ALTER TABLE public.legal_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legal_document_versions ENABLE ROW LEVEL SECURITY;
-- anon não executa has_role: política própria, sem a verificação de administrador
CREATE POLICY "legal documents public read" ON public.legal_documents FOR SELECT TO anon
  USING (current_version_id IS NOT NULL);
CREATE POLICY "legal documents read" ON public.legal_documents FOR SELECT TO authenticated
  USING (current_version_id IS NOT NULL OR public.has_role(auth.uid(), 'admin'));
-- Público: só versões publicadas. Rascunhos: só o administrador da plataforma.
CREATE POLICY "legal versions public read" ON public.legal_document_versions FOR SELECT TO anon
  USING (status = 'publicado');
CREATE POLICY "legal versions read" ON public.legal_document_versions FOR SELECT TO authenticated
  USING (status = 'publicado' OR public.has_role(auth.uid(), 'admin'));

-- ============================================================ Registros de aceite (imutáveis)
CREATE TABLE public.legal_acceptances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,              -- sem FK: o registro sobrevive à exclusão da conta (prova do aceite)
  user_email text,
  store_id uuid,                      -- empresa (loja) em nome da qual o proprietário aceitou; NULL = aceite da conta
  store_name text,
  document_id uuid NOT NULL REFERENCES public.legal_documents(id) ON DELETE RESTRICT,
  version_id uuid NOT NULL REFERENCES public.legal_document_versions(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('aceite', 'ciencia')),
  method text NOT NULL CHECK (method IN ('cadastro', 'atualizacao', 'central')),
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  declared_at timestamptz,            -- cadastro: quando marcou as caixas (antes de confirmar o e-mail)
  ip inet,                            -- prova da contratação eletrônica (informado pelo servidor)
  user_agent text,
  document_slug text NOT NULL,
  document_title text NOT NULL,
  version_number integer NOT NULL,
  content_snapshot text NOT NULL,
  content_sha256 text NOT NULL
);
CREATE INDEX legal_acceptances_user ON public.legal_acceptances (user_id, document_id, accepted_at DESC);
CREATE INDEX legal_acceptances_doc ON public.legal_acceptances (document_id, version_number);
CREATE INDEX legal_acceptances_store ON public.legal_acceptances (store_id) WHERE store_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.legal_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  RAISE EXCEPTION 'Registro imutável (%): não pode ser alterado nem excluído.', TG_TABLE_NAME;
END $$;
CREATE TRIGGER legal_acceptances_immutable BEFORE UPDATE OR DELETE ON public.legal_acceptances
  FOR EACH ROW EXECUTE FUNCTION public.legal_immutable();
CREATE TRIGGER legal_acceptances_no_truncate BEFORE TRUNCATE ON public.legal_acceptances
  FOR EACH STATEMENT EXECUTE FUNCTION public.legal_immutable();

GRANT SELECT ON public.legal_acceptances TO authenticated;
GRANT ALL ON public.legal_acceptances TO service_role;
ALTER TABLE public.legal_acceptances ENABLE ROW LEVEL SECURITY;
CREATE POLICY "legal acceptances own or admin" ON public.legal_acceptances FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'));

-- ============================================================ Consentimentos opcionais
CREATE TABLE public.legal_consent_purposes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9_]{3,40}$'),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 160),
  description text NOT NULL CHECK (length(trim(description)) BETWEEN 10 AND 2000),
  active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.legal_consent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  purpose_id uuid NOT NULL REFERENCES public.legal_consent_purposes(id) ON DELETE RESTRICT,
  granted boolean NOT NULL,
  purpose_title text NOT NULL,
  purpose_description text NOT NULL,
  ip inet,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX legal_consent_events_user ON public.legal_consent_events (user_id, purpose_id, created_at DESC);
CREATE TRIGGER legal_consent_events_immutable BEFORE UPDATE OR DELETE ON public.legal_consent_events
  FOR EACH ROW EXECUTE FUNCTION public.legal_immutable();
CREATE TRIGGER legal_consent_events_no_truncate BEFORE TRUNCATE ON public.legal_consent_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.legal_immutable();

GRANT SELECT ON public.legal_consent_purposes TO anon, authenticated;
GRANT SELECT ON public.legal_consent_events TO authenticated;
GRANT ALL ON public.legal_consent_purposes, public.legal_consent_events TO service_role;
ALTER TABLE public.legal_consent_purposes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legal_consent_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "consent purposes public read" ON public.legal_consent_purposes FOR SELECT TO anon
  USING (active);
CREATE POLICY "consent purposes read" ON public.legal_consent_purposes FOR SELECT TO authenticated
  USING (active OR public.has_role(auth.uid(), 'admin'));
CREATE POLICY "consent events own or admin" ON public.legal_consent_events FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'));

-- ============================================================ Solicitações do titular (LGPD art. 18)
CREATE TABLE public.privacy_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  user_email text,
  store_id uuid,
  store_name text,
  kind text NOT NULL CHECK (kind IN ('acesso', 'correcao', 'exportacao', 'exclusao', 'contato')),
  details text CHECK (details IS NULL OR length(details) <= 4000),
  status text NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta', 'em_analise', 'concluida', 'recusada')),
  response text CHECK (response IS NULL OR length(response) <= 4000),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Prazo de referência de 15 dias (art. 19, II, da LGPD); a regra aplicável a cada pedido é confirmada pelo jurídico.
  due_at timestamptz NOT NULL DEFAULT now() + interval '15 days',
  updated_at timestamptz NOT NULL DEFAULT now(),
  handled_by uuid,
  handled_at timestamptz
);
CREATE INDEX privacy_requests_user ON public.privacy_requests (user_id, created_at DESC);
CREATE INDEX privacy_requests_open ON public.privacy_requests (status, due_at) WHERE status IN ('aberta', 'em_analise');
GRANT SELECT ON public.privacy_requests TO authenticated;
GRANT ALL ON public.privacy_requests TO service_role;
ALTER TABLE public.privacy_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY "privacy requests own or admin" ON public.privacy_requests FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'));
-- Pedidos não são excluídos (histórico de atendimento ao titular).
CREATE OR REPLACE FUNCTION public.privacy_requests_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Solicitações de privacidade não são excluídas.'; END IF;
  IF NEW.user_id <> OLD.user_id OR NEW.kind <> OLD.kind OR NEW.created_at <> OLD.created_at
     OR NEW.details IS DISTINCT FROM OLD.details THEN
    RAISE EXCEPTION 'Os dados do pedido não podem ser alterados.';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER privacy_requests_guard BEFORE UPDATE OR DELETE ON public.privacy_requests
  FOR EACH ROW EXECUTE FUNCTION public.privacy_requests_guard();

-- ============================================================ Renderização e checagem para publicação
-- Marcadores aceitos no texto: {{razao_social}} {{nome_comercial}} {{cnpj}} {{endereco}} {{email_juridico}}
-- {{email_privacidade}} {{encarregado_nome}} {{telefone_contato}} {{foro}} {{data_vigencia}}
CREATE OR REPLACE FUNCTION public.legal_tokens() RETURNS jsonb
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'razao_social', nullif(trim(s.razao_social), ''), 'nome_comercial', nullif(trim(s.nome_comercial), ''),
    'cnpj', nullif(trim(s.cnpj), ''), 'endereco', nullif(trim(s.endereco), ''),
    'email_juridico', nullif(trim(s.email_juridico), ''), 'email_privacidade', nullif(trim(s.email_privacidade), ''),
    'encarregado_nome', nullif(trim(s.encarregado_nome), ''), 'telefone_contato', nullif(trim(s.telefone_contato), ''),
    'foro', nullif(trim(s.foro), ''),
    'data_vigencia', to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY'))
  FROM legal_company_settings s WHERE s.id;
$$;

CREATE OR REPLACE FUNCTION public.legal_render(_content text) RETURNS text
LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $$
DECLARE t jsonb := public.legal_tokens(); k text; v text; r text := _content;
BEGIN
  FOR k, v IN SELECT key, value FROM jsonb_each_text(t) LOOP
    IF v IS NOT NULL THEN r := replace(r, '{{' || k || '}}', v); END IF;
  END LOOP;
  RETURN r;
END $$;

-- Problemas que impedem publicar (lista vazia = pode publicar).
CREATE OR REPLACE FUNCTION public.legal_publish_problems(_content text) RETURNS text[]
LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $$
DECLARE r text := public.legal_render(_content); out text[] := '{}'; m text;
  labels jsonb := '{"razao_social":"razão social","nome_comercial":"nome comercial","cnpj":"CNPJ","endereco":"endereço",
    "email_juridico":"e-mail jurídico","email_privacidade":"e-mail de privacidade","encarregado_nome":"nome do encarregado (DPO)",
    "telefone_contato":"telefone de contato","foro":"foro (comarca)"}';
BEGIN
  IF position('[PENDENTE' IN upper(r)) > 0 THEN
    out := out || format('O texto ainda tem %s trecho(s) marcado(s) como [PENDENTE].',
      (SELECT count(*) FROM regexp_matches(upper(r), '\[PENDENTE', 'g')));
  END IF;
  FOR m IN SELECT DISTINCT (regexp_matches(r, '\{\{([a-zA-Z_]+)\}\}', 'g'))[1] LOOP
    out := out || CASE WHEN labels ? m THEN format('Preencha "%s" nos dados da empresa.', labels->>m)
                       ELSE format('Marcador desconhecido no texto: {{%s}}.', m) END;
  END LOOP;
  RETURN out;
END $$;
-- legal_tokens / legal_render / legal_publish_problems só leem dados públicos (dados da empresa e o texto informado).

-- ============================================================ Pendências de aceite
-- Versão de referência: a última publicada que exige novo aceite (ou a primeira publicada).
CREATE OR REPLACE FUNCTION public.legal_baseline_number(_document_id uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT coalesce(max(version_number) FILTER (WHERE requires_reacceptance), min(version_number))
  FROM legal_document_versions WHERE document_id = _document_id AND status = 'publicado';
$$;

CREATE OR REPLACE FUNCTION public.legal_pending_for(_user uuid)
RETURNS TABLE (document_id uuid, slug text, title text, kind text, audience text, version_id uuid,
               version_number integer, store_id uuid, store_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH docs AS (
    SELECT d.*, v.version_number AS cur_number, public.legal_baseline_number(d.id) AS base
    FROM legal_documents d JOIN legal_document_versions v ON v.id = d.current_version_id
    WHERE d.acceptance_kind <> 'nenhum'
  ), targets AS (
    SELECT d.*, NULL::uuid AS t_store, NULL::text AS t_store_name FROM docs d WHERE d.audience = 'todos'
    UNION ALL
    SELECT d.*, s.id, s.name FROM docs d
      JOIN store_members m ON m.user_id = _user AND m.role = 'owner' AND m.deactivated_at IS NULL
      JOIN stores s ON s.id = m.store_id
    WHERE d.audience = 'proprietarios'
  )
  SELECT t.id, t.slug, t.title, t.acceptance_kind, t.audience, t.current_version_id, t.cur_number, t.t_store, t.t_store_name
  FROM targets t
  WHERE NOT EXISTS (
    SELECT 1 FROM legal_acceptances a
    WHERE a.user_id = _user AND a.document_id = t.id
      AND a.store_id IS NOT DISTINCT FROM t.t_store
      AND a.version_number >= t.base
      AND a.accepted_at >= coalesce(t.reaccept_after, '-infinity'::timestamptz)
  )
  ORDER BY t.sort_order, t.t_store_name NULLS FIRST;
$$;
REVOKE ALL ON FUNCTION public.legal_pending_for(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.legal_pending_for(uuid) TO service_role;

-- O que a conta conectada ainda precisa aceitar (vazio = em dia).
CREATE OR REPLACE FUNCTION public.legal_my_pending()
RETURNS TABLE (document_id uuid, slug text, title text, kind text, audience text, version_id uuid,
               version_number integer, store_id uuid, store_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT * FROM public.legal_pending_for(auth.uid()) WHERE auth.uid() IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.legal_my_pending() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.legal_my_pending() TO authenticated;

-- ============================================================ Registro de aceite (somente servidor)
-- _items: [{"version_id": uuid, "store_id": uuid|null}]. Exige cobrir TODAS as pendências (validação no backend);
-- itens já em dia são ignorados (idempotente). Retorna quantos registros foram gravados.
CREATE OR REPLACE FUNCTION public.legal_record_acceptances(_user uuid, _items jsonb, _method text,
  _ip text DEFAULT NULL, _user_agent text DEFAULT NULL, _declared_at timestamptz DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p record; v legal_document_versions; _email text; _n integer := 0; _ipv inet;
BEGIN
  IF _user IS NULL THEN RAISE EXCEPTION 'Usuário não identificado.'; END IF;
  IF _method NOT IN ('cadastro', 'atualizacao', 'central') THEN RAISE EXCEPTION 'Forma de aceite inválida.'; END IF;
  IF _items IS NULL OR jsonb_typeof(_items) <> 'array' THEN RAISE EXCEPTION 'Lista de documentos inválida.'; END IF;
  SELECT email INTO _email FROM auth.users WHERE id = _user;
  IF NOT FOUND THEN RAISE EXCEPTION 'Usuário não encontrado.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('legal-accept:' || _user::text, 0));
  BEGIN _ipv := nullif(trim(_ip), '')::inet; EXCEPTION WHEN others THEN _ipv := NULL; END;
  IF _declared_at IS NOT NULL AND (_declared_at > now() + interval '5 minutes' OR _declared_at < now() - interval '30 days') THEN
    _declared_at := NULL;
  END IF;

  -- Todo item enviado precisa ser a versão vigente de um documento que exige aceite.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(_items) i
    LEFT JOIN legal_documents d ON d.current_version_id = (i->>'version_id')::uuid
    WHERE d.id IS NULL OR d.acceptance_kind = 'nenhum'
  ) THEN
    RAISE EXCEPTION 'Um dos documentos foi atualizado ou não exige aceite. Recarregue a página e leia a versão vigente.';
  END IF;

  FOR p IN SELECT * FROM public.legal_pending_for(_user) LOOP
    IF NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(_items) i
      WHERE (i->>'version_id')::uuid = p.version_id
        AND nullif(i->>'store_id', '')::uuid IS NOT DISTINCT FROM p.store_id
    ) THEN
      RAISE EXCEPTION 'É necessário aceitar todos os documentos obrigatórios (falta: %).', p.title;
    END IF;
    SELECT * INTO v FROM legal_document_versions WHERE id = p.version_id;
    INSERT INTO legal_acceptances (user_id, user_email, store_id, store_name, document_id, version_id, kind, method,
      declared_at, ip, user_agent, document_slug, document_title, version_number, content_snapshot, content_sha256)
    VALUES (_user, _email, p.store_id, p.store_name, p.document_id, v.id, p.kind, _method,
      CASE WHEN _method = 'cadastro' THEN _declared_at END, _ipv, left(_user_agent, 500),
      p.slug, v.title, v.version_number, v.content, v.content_sha256);
    _n := _n + 1;
  END LOOP;
  RETURN _n;
END $$;
REVOKE ALL ON FUNCTION public.legal_record_acceptances(uuid, jsonb, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.legal_record_acceptances(uuid, jsonb, text, text, text, timestamptz) TO service_role;

-- ============================================================ Consentimento opcional (somente servidor)
CREATE OR REPLACE FUNCTION public.legal_record_consent(_user uuid, _purpose_id uuid, _granted boolean,
  _ip text DEFAULT NULL, _user_agent text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c legal_consent_purposes; _last boolean; _ipv inet;
BEGIN
  IF _user IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = _user) THEN RAISE EXCEPTION 'Usuário não encontrado.'; END IF;
  SELECT * INTO c FROM legal_consent_purposes WHERE id = _purpose_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Finalidade de consentimento não encontrada.'; END IF;
  IF _granted AND NOT c.active THEN RAISE EXCEPTION 'Esta finalidade não está disponível.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('legal-consent:' || _user::text, 0));
  SELECT granted INTO _last FROM legal_consent_events WHERE user_id = _user AND purpose_id = _purpose_id ORDER BY created_at DESC LIMIT 1;
  IF _last IS NOT DISTINCT FROM _granted THEN RETURN; END IF;   -- sem mudança: não grava de novo
  IF _last IS NULL AND NOT _granted THEN RETURN; END IF;          -- nunca consentiu: recusa não gera registro
  BEGIN _ipv := nullif(trim(_ip), '')::inet; EXCEPTION WHEN others THEN _ipv := NULL; END;
  INSERT INTO legal_consent_events (user_id, purpose_id, granted, purpose_title, purpose_description, ip, user_agent)
  VALUES (_user, _purpose_id, _granted, c.title, c.description, _ipv, left(_user_agent, 500));
END $$;
REVOKE ALL ON FUNCTION public.legal_record_consent(uuid, uuid, boolean, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.legal_record_consent(uuid, uuid, boolean, text, text) TO service_role;

-- ============================================================ Central de Privacidade (usuário)
CREATE OR REPLACE FUNCTION public.privacy_request_create(_kind text, _details text, _store_id uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _uid uuid := auth.uid(); _email text; _store_name text; _id uuid;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'Entre na sua conta para fazer a solicitação.'; END IF;
  IF _kind NOT IN ('acesso', 'correcao', 'exportacao', 'exclusao', 'contato') THEN RAISE EXCEPTION 'Tipo de solicitação inválido.'; END IF;
  IF _kind IN ('correcao', 'contato') AND length(trim(coalesce(_details, ''))) < 10 THEN
    RAISE EXCEPTION 'Descreva o pedido com pelo menos 10 caracteres.';
  END IF;
  IF length(coalesce(_details, '')) > 4000 THEN RAISE EXCEPTION 'Texto muito longo (máximo de 4.000 caracteres).'; END IF;
  IF _store_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM store_members WHERE store_id = _store_id AND user_id = _uid) THEN
      RAISE EXCEPTION 'Você não participa desta loja.';
    END IF;
    SELECT name INTO _store_name FROM stores WHERE id = _store_id;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('privacy-request:' || _uid::text, 0));
  IF EXISTS (SELECT 1 FROM privacy_requests WHERE user_id = _uid AND kind = _kind AND status IN ('aberta', 'em_analise')) THEN
    RAISE EXCEPTION 'Já existe uma solicitação deste tipo em andamento.';
  END IF;
  IF (SELECT count(*) FROM privacy_requests WHERE user_id = _uid AND created_at > now() - interval '30 days') >= 10 THEN
    RAISE EXCEPTION 'Limite de solicitações atingido. Fale com o encarregado pelo e-mail de privacidade.';
  END IF;
  SELECT email INTO _email FROM auth.users WHERE id = _uid;
  INSERT INTO privacy_requests (user_id, user_email, store_id, store_name, kind, details)
  VALUES (_uid, _email, _store_id, _store_name, _kind, nullif(trim(_details), ''))
  RETURNING id INTO _id;
  RETURN _id;
END $$;
REVOKE ALL ON FUNCTION public.privacy_request_create(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.privacy_request_create(text, text, uuid) TO authenticated;

-- Cópia dos dados pessoais da própria conta. Não inclui dados de clientes das lojas (a loja é a controladora deles).
CREATE OR REPLACE FUNCTION public.privacy_my_data() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _uid uuid := auth.uid(); r jsonb;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'Entre na sua conta.'; END IF;
  SELECT jsonb_build_object(
    'gerado_em', now(),
    'conta', (SELECT jsonb_build_object('id', u.id, 'email', u.email, 'criada_em', u.created_at,
        'email_confirmado_em', u.email_confirmed_at, 'ultimo_acesso_em', u.last_sign_in_at,
        'provedores_de_login', u.raw_app_meta_data->'providers')
      FROM auth.users u WHERE u.id = _uid),
    'lojas', coalesce((SELECT jsonb_agg(jsonb_build_object('loja', s.name, 'perfil', m.role, 'desde', m.created_at,
        'desativado_em', m.deactivated_at, 'nome_no_mercado_phone', m.mp_seller_name,
        'permissoes', jsonb_build_object('ver_custos', m.can_view_costs, 'ver_financeiro', m.can_view_finance,
          'descontos', m.can_give_discounts, 'aprovar_avaliacoes', m.can_approve_evaluations, 'estoque', m.can_manage_inventory,
          'equipe', m.can_manage_team, 'registrar_vendas', m.can_register_sales, 'cancelar_vendas', m.can_cancel_sales,
          'recebimentos', m.can_register_payments, 'estornos', m.can_reverse_payments, 'aprovar_crediario', m.can_approve_credit,
          'renegociar', m.can_renegotiate, 'contratos', m.can_view_contracts, 'atendimento', m.can_attend_chats, 'ia', m.can_use_ai))
        ORDER BY m.created_at)
      FROM store_members m JOIN stores s ON s.id = m.store_id WHERE m.user_id = _uid), '[]'::jsonb),
    'aceites', coalesce((SELECT jsonb_agg(jsonb_build_object('documento', a.document_title, 'versao', a.version_number,
        'tipo', a.kind, 'forma', a.method, 'loja', a.store_name, 'aceito_em', a.accepted_at, 'ip', a.ip,
        'navegador', a.user_agent, 'hash_sha256', a.content_sha256) ORDER BY a.accepted_at)
      FROM legal_acceptances a WHERE a.user_id = _uid), '[]'::jsonb),
    'consentimentos', coalesce((SELECT jsonb_agg(jsonb_build_object('finalidade', e.purpose_title, 'concedido', e.granted,
        'em', e.created_at, 'ip', e.ip) ORDER BY e.created_at)
      FROM legal_consent_events e WHERE e.user_id = _uid), '[]'::jsonb),
    'solicitacoes_de_privacidade', coalesce((SELECT jsonb_agg(jsonb_build_object('tipo', q.kind, 'situacao', q.status,
        'detalhes', q.details, 'resposta', q.response, 'criada_em', q.created_at) ORDER BY q.created_at)
      FROM privacy_requests q WHERE q.user_id = _uid), '[]'::jsonb),
    'vendas_registradas_como_vendedor', (SELECT count(*) FROM sales WHERE seller_id = _uid),
    'observacao', 'Dados de clientes, vendas e conversas das lojas pertencem a cada loja (controladora) e são solicitados a ela.'
  ) INTO r;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.privacy_my_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.privacy_my_data() TO authenticated;

-- ============================================================ Administração (somente administrador da plataforma)
CREATE OR REPLACE FUNCTION public.admin_legal_save_company(_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _before jsonb; _after jsonb;
BEGIN
  PERFORM public.require_platform_admin();
  SELECT to_jsonb(s) - 'updated_at' - 'updated_by' - 'id' INTO _before FROM legal_company_settings s WHERE s.id FOR UPDATE;
  UPDATE legal_company_settings SET
    razao_social = nullif(trim(_data->>'razao_social'), ''), nome_comercial = nullif(trim(_data->>'nome_comercial'), ''),
    cnpj = nullif(trim(_data->>'cnpj'), ''), endereco = nullif(trim(_data->>'endereco'), ''),
    email_juridico = nullif(trim(_data->>'email_juridico'), ''), email_privacidade = nullif(trim(_data->>'email_privacidade'), ''),
    encarregado_nome = nullif(trim(_data->>'encarregado_nome'), ''), telefone_contato = nullif(trim(_data->>'telefone_contato'), ''),
    foro = nullif(trim(_data->>'foro'), ''), updated_at = now(), updated_by = auth.uid()
  WHERE id;
  SELECT to_jsonb(s) - 'updated_at' - 'updated_by' - 'id' INTO _after FROM legal_company_settings s WHERE s.id;
  IF _after->>'cnpj' IS NOT NULL AND length(regexp_replace(_after->>'cnpj', '\D', '', 'g')) <> 14 THEN
    RAISE EXCEPTION 'CNPJ deve ter 14 dígitos.';
  END IF;
  INSERT INTO admin_audit (actor, action, before, after) VALUES (auth.uid(), 'legal_company_updated', _before, _after);
END $$;

CREATE OR REPLACE FUNCTION public.admin_legal_set_document(_document_id uuid, _acceptance_kind text, _audience text, _summary text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE d legal_documents;
BEGIN
  PERFORM public.require_platform_admin();
  SELECT * INTO d FROM legal_documents WHERE id = _document_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Documento não encontrado.'; END IF;
  UPDATE legal_documents SET acceptance_kind = _acceptance_kind, audience = _audience, summary = nullif(trim(_summary), '')
  WHERE id = _document_id;
  INSERT INTO admin_audit (actor, action, before, after) VALUES (auth.uid(), 'legal_document_settings',
    jsonb_build_object('documento', d.slug, 'aceite', d.acceptance_kind, 'publico', d.audience),
    jsonb_build_object('documento', d.slug, 'aceite', _acceptance_kind, 'publico', _audience));
END $$;

-- Cria (sem _version_id) ou atualiza o rascunho do documento. Versão publicada nunca é editada.
CREATE OR REPLACE FUNCTION public.admin_legal_save_draft(_document_id uuid, _version_id uuid, _title text, _content text,
  _change_summary text, _requires_reacceptance boolean)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _id uuid; _next integer;
BEGIN
  PERFORM public.require_platform_admin();
  PERFORM 1 FROM legal_documents WHERE id = _document_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Documento não encontrado.'; END IF;
  IF _version_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM legal_document_versions WHERE document_id = _document_id AND status = 'rascunho') THEN
      RAISE EXCEPTION 'Este documento já tem um rascunho. Edite o rascunho existente.';
    END IF;
    SELECT coalesce(max(version_number), 0) + 1 INTO _next FROM legal_document_versions WHERE document_id = _document_id;
    INSERT INTO legal_document_versions (document_id, version_number, title, content, change_summary, requires_reacceptance, created_by, updated_by)
    VALUES (_document_id, _next, trim(_title), _content, nullif(trim(_change_summary), ''), coalesce(_requires_reacceptance, true), auth.uid(), auth.uid())
    RETURNING id INTO _id;
  ELSE
    UPDATE legal_document_versions SET title = trim(_title), content = _content, change_summary = nullif(trim(_change_summary), ''),
      requires_reacceptance = coalesce(_requires_reacceptance, true), updated_by = auth.uid(), updated_at = now()
    WHERE id = _version_id AND document_id = _document_id AND status = 'rascunho'
    RETURNING id INTO _id;
    IF _id IS NULL THEN RAISE EXCEPTION 'Rascunho não encontrado (versões publicadas não são editadas).'; END IF;
  END IF;
  RETURN _id;
END $$;

CREATE OR REPLACE FUNCTION public.admin_legal_delete_draft(_version_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v legal_document_versions;
BEGIN
  PERFORM public.require_platform_admin();
  SELECT * INTO v FROM legal_document_versions WHERE id = _version_id;
  IF NOT FOUND OR v.status <> 'rascunho' THEN RAISE EXCEPTION 'Só rascunhos podem ser descartados.'; END IF;
  DELETE FROM legal_document_versions WHERE id = _version_id;
  INSERT INTO admin_audit (actor, action, before) VALUES (auth.uid(), 'legal_draft_discarded',
    jsonb_build_object('documento_id', v.document_id, 'versao', v.version_number, 'titulo', v.title));
END $$;

-- Publicação: decisão humana do administrador, com nota de revisão jurídica. Recusa texto com pendências.
CREATE OR REPLACE FUNCTION public.admin_legal_publish(_version_id uuid, _review_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v legal_document_versions; d legal_documents; _problems text[]; _final text;
BEGIN
  PERFORM public.require_platform_admin();
  SELECT * INTO v FROM legal_document_versions WHERE id = _version_id;
  IF NOT FOUND OR v.status <> 'rascunho' THEN RAISE EXCEPTION 'Rascunho não encontrado.'; END IF;
  SELECT * INTO d FROM legal_documents WHERE id = v.document_id FOR UPDATE;
  IF length(trim(coalesce(_review_note, ''))) < 10 THEN
    RAISE EXCEPTION 'Informe quem fez a revisão jurídica e quando (mínimo de 10 caracteres).';
  END IF;
  _problems := public.legal_publish_problems(v.content);
  IF cardinality(_problems) > 0 THEN
    RAISE EXCEPTION 'Não é possível publicar: %', array_to_string(_problems, ' ');
  END IF;
  _final := public.legal_render(v.content);
  UPDATE legal_document_versions SET content = _final, content_sha256 = encode(sha256(convert_to(_final, 'UTF8')), 'hex'),
    status = 'publicado', review_note = trim(_review_note), published_at = now(), published_by = auth.uid(),
    updated_by = auth.uid(), updated_at = now()
  WHERE id = _version_id;
  UPDATE legal_documents SET current_version_id = _version_id, title = v.title WHERE id = d.id;
  INSERT INTO admin_audit (actor, action, reason, after) VALUES (auth.uid(), 'legal_version_published', trim(_review_note),
    jsonb_build_object('documento', d.slug, 'versao', v.version_number, 'exige_novo_aceite', v.requires_reacceptance,
      'hash_sha256', encode(sha256(convert_to(_final, 'UTF8')), 'hex')));
END $$;

CREATE OR REPLACE FUNCTION public.admin_legal_request_reacceptance(_document_id uuid, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE d legal_documents;
BEGIN
  PERFORM public.require_platform_admin();
  SELECT * INTO d FROM legal_documents WHERE id = _document_id FOR UPDATE;
  IF NOT FOUND OR d.current_version_id IS NULL THEN RAISE EXCEPTION 'Documento sem versão publicada.'; END IF;
  IF d.acceptance_kind = 'nenhum' THEN RAISE EXCEPTION 'Este documento não exige aceite.'; END IF;
  IF length(trim(coalesce(_reason, ''))) < 5 THEN RAISE EXCEPTION 'Informe o motivo.'; END IF;
  UPDATE legal_documents SET reaccept_after = clock_timestamp() WHERE id = _document_id;
  INSERT INTO admin_audit (actor, action, reason, after) VALUES (auth.uid(), 'legal_reacceptance_requested', trim(_reason),
    jsonb_build_object('documento', d.slug));
END $$;

-- Situação de cada conta (e de cada loja, nos documentos de proprietários) para um documento.
CREATE OR REPLACE FUNCTION public.admin_legal_status(_document_id uuid)
RETURNS TABLE (user_id uuid, email text, store_id uuid, store_name text, status text, version_number integer,
               accepted_at timestamptz, method text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE d legal_documents; _base integer;
BEGIN
  PERFORM public.require_platform_admin();
  SELECT * INTO d FROM legal_documents WHERE id = _document_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Documento não encontrado.'; END IF;
  _base := public.legal_baseline_number(d.id);
  RETURN QUERY
  WITH targets AS (
    SELECT u.id AS uid, u.email::text AS uemail, NULL::uuid AS sid, NULL::text AS sname
    FROM auth.users u WHERE d.audience = 'todos'
    UNION ALL
    SELECT u.id, u.email::text, s.id, s.name FROM store_members m JOIN auth.users u ON u.id = m.user_id
      JOIN stores s ON s.id = m.store_id
    WHERE d.audience = 'proprietarios' AND m.role = 'owner' AND m.deactivated_at IS NULL
  )
  SELECT t.uid, t.uemail, t.sid, t.sname,
    CASE WHEN d.current_version_id IS NULL OR d.acceptance_kind = 'nenhum' THEN 'nao_exigido'
         WHEN a.id IS NOT NULL AND a.version_number >= _base AND a.accepted_at >= coalesce(d.reaccept_after, '-infinity'::timestamptz) THEN 'em_dia'
         ELSE 'pendente' END,
    a.version_number, a.accepted_at, a.method
  FROM targets t
  LEFT JOIN LATERAL (
    SELECT * FROM legal_acceptances x WHERE x.user_id = t.uid AND x.document_id = d.id AND x.store_id IS NOT DISTINCT FROM t.sid
    ORDER BY x.accepted_at DESC LIMIT 1
  ) a ON true
  ORDER BY 5 DESC, t.uemail;
END $$;

CREATE OR REPLACE FUNCTION public.admin_privacy_request_update(_id uuid, _status text, _response text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE q privacy_requests;
BEGIN
  PERFORM public.require_platform_admin();
  IF _status NOT IN ('aberta', 'em_analise', 'concluida', 'recusada') THEN RAISE EXCEPTION 'Situação inválida.'; END IF;
  SELECT * INTO q FROM privacy_requests WHERE id = _id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitação não encontrada.'; END IF;
  IF _status IN ('concluida', 'recusada') AND length(trim(coalesce(_response, ''))) < 10 THEN
    RAISE EXCEPTION 'Registre a resposta dada ao titular (mínimo de 10 caracteres).';
  END IF;
  UPDATE privacy_requests SET status = _status, response = nullif(trim(_response), ''), handled_by = auth.uid(), handled_at = now()
  WHERE id = _id;
  INSERT INTO admin_audit (actor, action, reason, before, after) VALUES (auth.uid(), 'privacy_request_updated', nullif(trim(_response), ''),
    jsonb_build_object('solicitacao', q.id, 'tipo', q.kind, 'situacao', q.status), jsonb_build_object('situacao', _status));
END $$;

CREATE OR REPLACE FUNCTION public.admin_consent_purpose_save(_id uuid, _code text, _title text, _description text, _active boolean)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c legal_consent_purposes; _rid uuid;
BEGIN
  PERFORM public.require_platform_admin();
  IF _id IS NULL THEN
    INSERT INTO legal_consent_purposes (code, title, description, active) VALUES (lower(trim(_code)), trim(_title), trim(_description), coalesce(_active, false))
    RETURNING id INTO _rid;
  ELSE
    SELECT * INTO c FROM legal_consent_purposes WHERE id = _id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Finalidade não encontrada.'; END IF;
    -- Texto de finalidade com consentimentos já dados não muda: crie outra finalidade.
    IF (c.title <> trim(_title) OR c.description <> trim(_description))
       AND EXISTS (SELECT 1 FROM legal_consent_events WHERE purpose_id = _id) THEN
      RAISE EXCEPTION 'Esta finalidade já tem consentimentos registrados; o texto não pode mudar. Crie uma nova finalidade.';
    END IF;
    UPDATE legal_consent_purposes SET title = trim(_title), description = trim(_description), active = coalesce(_active, false), updated_at = now()
    WHERE id = _id RETURNING id INTO _rid;
  END IF;
  INSERT INTO admin_audit (actor, action, after) VALUES (auth.uid(), 'legal_consent_purpose_saved',
    jsonb_build_object('codigo', lower(trim(_code)), 'titulo', trim(_title), 'ativo', coalesce(_active, false)));
  RETURN _rid;
END $$;

REVOKE ALL ON FUNCTION public.admin_legal_save_company(jsonb), public.admin_legal_set_document(uuid, text, text, text),
  public.admin_legal_save_draft(uuid, uuid, text, text, text, boolean), public.admin_legal_delete_draft(uuid),
  public.admin_legal_publish(uuid, text), public.admin_legal_request_reacceptance(uuid, text), public.admin_legal_status(uuid),
  public.admin_privacy_request_update(uuid, text, text), public.admin_consent_purpose_save(uuid, text, text, text, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_legal_save_company(jsonb), public.admin_legal_set_document(uuid, text, text, text),
  public.admin_legal_save_draft(uuid, uuid, text, text, text, boolean), public.admin_legal_delete_draft(uuid),
  public.admin_legal_publish(uuid, text), public.admin_legal_request_reacceptance(uuid, text), public.admin_legal_status(uuid),
  public.admin_privacy_request_update(uuid, text, text), public.admin_consent_purpose_save(uuid, text, text, text, boolean)
  TO authenticated;
REVOKE ALL ON FUNCTION public.legal_versions_guard(), public.legal_documents_guard(), public.legal_immutable(),
  public.privacy_requests_guard(), public.legal_baseline_number(uuid) FROM PUBLIC, anon, authenticated;

-- ============================================================ Endurecimento apontado pelo verificador do Supabase
-- Funções de gatilho não precisam ser chamáveis por visitantes anônimos (gatilhos rodam sem esse privilégio).
REVOKE EXECUTE ON FUNCTION public.conversation_assign_guard(), public.conversation_assign_log(),
  public.opportunities_seller_guard(), public.store_members_active_guard() FROM PUBLIC, anon;
ALTER FUNCTION public.lead_registered_name(text) SET search_path TO 'public';

-- ============================================================ Documentos iniciais (rascunhos, sem publicação)
-- Minutas em docs/juridico/*.md. Ficam como rascunho até revisão jurídica e publicação pelo administrador.

WITH d AS (
  INSERT INTO public.legal_documents (slug, title, summary, sort_order, acceptance_kind, audience)
  VALUES ('termos-de-uso', 'Termos e Condições de Uso', 'Regras de uso da plataforma MLI Gestão.', 10, 'aceite', 'todos') RETURNING id
)
INSERT INTO public.legal_document_versions (document_id, version_number, title, content, change_summary, requires_reacceptance)
SELECT d.id, 1, 'Termos e Condições de Uso', $doc$[PENDENTE: minuta elaborada a partir do funcionamento atual do sistema. Exige revisão e aprovação por advogado antes da publicação. Remova este aviso somente depois da revisão.]

Versão vigente a partir de {{data_vigencia}}.

## 1. Quem somos

O MLI Gestão (a "Plataforma") é um software de gestão empresarial oferecido como serviço (SaaS) por {{razao_social}}, nome comercial {{nome_comercial}}, inscrita no CNPJ sob o nº {{cnpj}}, com sede em {{endereco}} ("Fornecedora").

Contato jurídico: {{email_juridico}}. Assuntos de privacidade e proteção de dados: {{email_privacidade}}.

## 2. Aceitação destes Termos

1. Ao criar uma conta, acessar ou utilizar a Plataforma, o usuário declara ter lido e aceito estes Termos, a Política de Uso Aceitável e demais documentos indicados como de aceite obrigatório na Central Jurídica, e declara ter tomado ciência da Política de Privacidade.
2. O aceite é registrado eletronicamente, com identificação do usuário, do documento, da versão e da data e hora, nos termos da Política de Privacidade.
3. Quem utiliza a Plataforma em nome de uma empresa declara ter poderes para vinculá-la a estes Termos.

## 3. Definições

- **Loja ou Cliente:** pessoa física ou jurídica que cria uma loja na Plataforma para gerir seu negócio.
- **Proprietário:** usuário com perfil de proprietário de uma loja, responsável pela contratação e pela gestão da equipe.
- **Usuário:** toda pessoa com conta de acesso, incluindo proprietários, gerentes e vendedores convidados.
- **Dados da Loja:** informações inseridas ou importadas pela Loja, como estoque, vendas, clientes, conversas, documentos e lançamentos financeiros.

## 4. O que a Plataforma oferece

A Plataforma disponibiliza, conforme o plano contratado e as funcionalidades habilitadas, recursos como:

- controle de estoque de aparelhos por IMEI e de produtos por quantidade;
- registro de vendas, recibos, reservas, avaliação de aparelhos usados e trocas;
- financeiro, recebimentos, crediário e relatórios;
- cadastro de clientes e CRM;
- atendimento por WhatsApp e Instagram, quando a Loja conecta suas contas;
- importação de dados de outros sistemas, como o Mercado Phone;
- gestão de equipe com perfis e permissões;
- assistente de inteligência artificial supervisionado (MLI AI Admin), quando habilitado.

Funcionalidades indicadas na interface como "em desenvolvimento" ou "integração pendente" não fazem parte do serviço contratado até serem disponibilizadas.

## 5. Conta e acesso

1. O usuário deve informar dados verdadeiros, manter a senha em sigilo e não compartilhar o acesso.
2. O usuário é responsável pelas atividades realizadas com sua conta. Suspeitas de uso indevido devem ser comunicadas imediatamente pelo canal {{email_juridico}}.
3. O Proprietário define os perfis e permissões da equipe e responde pelos acessos que concede ou mantém ativos.
4. A Plataforma pode exigir novo aceite quando um documento obrigatório for atualizado. Enquanto o aceite estiver pendente, o acesso às funcionalidades pode ficar bloqueado.

## 6. Responsabilidades do usuário e da Loja

1. Utilizar a Plataforma conforme a lei, estes Termos e a Política de Uso Aceitável.
2. Garantir que possui base legal para tratar os dados pessoais de seus clientes, fornecedores e colaboradores que inserir na Plataforma, inclusive para comunicações por WhatsApp e Instagram.
3. Manter a exatidão das informações fiscais, comerciais e financeiras que registrar. A Plataforma não substitui contador, assessoria jurídica ou obrigações fiscais da Loja, inclusive emissão de nota fiscal.
4. Cumprir os termos dos serviços de terceiros que conectar à Plataforma, conforme a Política de Integrações com Terceiros.

## 7. Propriedade intelectual

O software, a marca, o layout e os materiais da Plataforma pertencem à Fornecedora ou a seus licenciadores. O uso é licenciado nos termos do Contrato de Licenciamento SaaS, sem transferência de propriedade. Os Dados da Loja continuam pertencendo à Loja.

## 8. Disponibilidade e alterações do serviço

1. A Fornecedora empregará esforços razoáveis para manter a Plataforma disponível, mas não garante funcionamento ininterrupto ou livre de erros. [PENDENTE: definir se haverá nível de serviço (SLA) e, se houver, percentual de disponibilidade e compensações.]
2. Manutenções, falhas de provedores de infraestrutura, de internet ou de serviços de terceiros integrados podem afetar o funcionamento.
3. Funcionalidades podem ser alteradas ou descontinuadas, com aviso prévio quando a alteração reduzir de forma relevante o serviço contratado. [PENDENTE: definir prazo de aviso prévio.]

## 9. Suspensão e encerramento

1. O acesso de uma loja pode ser suspenso por falta de pagamento, término do período de teste ou de cortesia, ou violação destes Termos, conforme a Política de Pagamento e Cancelamento.
2. Durante a suspensão, os Dados da Loja permanecem guardados e voltam a ficar disponíveis após a regularização.
3. O encerramento da conta e o tratamento posterior dos dados seguem a Política de Privacidade e o Acordo de Tratamento de Dados.

## 10. Limitação de responsabilidade

[PENDENTE: cláusula de limitação de responsabilidade, exclusões e teto indenizatório a ser definida com o advogado, observado o Código de Defesa do Consumidor quando aplicável.]

A Fornecedora não se responsabiliza por decisões comerciais tomadas com base nos dados registrados pela Loja, por conteúdos enviados por usuários ou por indisponibilidade de serviços de terceiros que a Loja escolheu integrar.

## 11. Alterações destes Termos

Estes Termos podem ser atualizados. A versão vigente fica publicada na Central Jurídica, com indicação da data. Mudanças relevantes serão comunicadas na Plataforma e, quando exigido, dependerão de novo aceite.

## 12. Lei aplicável e foro

Estes Termos são regidos pelas leis brasileiras, em especial o Código Civil, a Lei nº 12.965/2014 (Marco Civil da Internet), a Lei nº 13.709/2018 (LGPD) e, quando aplicável, a Lei nº 8.078/1990 (Código de Defesa do Consumidor). Fica eleito o foro da comarca de {{foro}}, ressalvado o foro do domicílio do consumidor quando a lei assim determinar.$doc$, 'Minuta inicial gerada a partir do funcionamento do sistema (requer revisão jurídica).', true FROM d;

WITH d AS (
  INSERT INTO public.legal_documents (slug, title, summary, sort_order, acceptance_kind, audience)
  VALUES ('politica-de-privacidade', 'Política de Privacidade', 'Como tratamos dados pessoais, conforme a LGPD.', 20, 'ciencia', 'todos') RETURNING id
)
INSERT INTO public.legal_document_versions (document_id, version_number, title, content, change_summary, requires_reacceptance)
SELECT d.id, 1, 'Política de Privacidade', $doc$[PENDENTE: minuta elaborada a partir do funcionamento atual do sistema. Exige revisão e aprovação por advogado antes da publicação. Remova este aviso somente depois da revisão.]

Versão vigente a partir de {{data_vigencia}}.

Esta Política explica como {{razao_social}} (nome comercial {{nome_comercial}}, CNPJ {{cnpj}}) trata dados pessoais no MLI Gestão, nos termos da Lei nº 13.709/2018 (LGPD) e da Lei nº 12.965/2014 (Marco Civil da Internet).

## 1. Papéis no tratamento de dados

- **Dados das contas de acesso** (proprietários, gerentes e vendedores): a Fornecedora atua como **controladora**.
- **Dados inseridos pelas lojas** sobre seus próprios clientes, fornecedores e colaboradores (cadastro de clientes, conversas de WhatsApp e Instagram, vendas, contratos, avaliações, documentos): a **loja é a controladora** e a Fornecedora atua como **operadora**, tratando esses dados somente conforme as instruções da loja e o Acordo de Tratamento de Dados (DPA).

Titulares de dados que são clientes de uma loja devem dirigir seus pedidos primeiro à própria loja. A Fornecedora apoiará a loja no atendimento, conforme o DPA.

## 2. Dados que tratamos como controladora

[PENDENTE: o advogado deve validar as bases legais indicadas em cada item abaixo.]

- **Dados de cadastro e autenticação:** e-mail, senha (armazenada pelo provedor de autenticação apenas em formato protegido), identificador da conta e, no login com Google, dados básicos do perfil Google informados no consentimento do próprio Google. Finalidade: criar e proteger a conta. Base legal: execução de contrato (inciso V).
- **Vínculo com lojas:** lojas de que o usuário participa, perfil (proprietário, gerente ou vendedor), permissões e eventual desativação. Finalidade: controle de acesso. Base legal: execução de contrato (inciso V) e legítimo interesse em segurança (inciso IX).
- **Registros de aceite:** documento, versão, data e hora, endereço IP e navegador (user agent) no momento do aceite, e cópia do texto aceito. Finalidade: comprovar a contratação e o aceite. Base legal: exercício regular de direitos (inciso VI) e cumprimento de obrigação legal (inciso II).
- **Registros de auditoria:** ações administrativas e alterações sensíveis (mudança de perfil, desativação de membros, exclusão de itens, ações do administrador da plataforma). Finalidade: segurança e prestação de contas. Base legal: legítimo interesse (inciso IX) e exercício regular de direitos (inciso VI).
- **Registros de acesso a aplicações:** [PENDENTE: confirmar com o provedor de infraestrutura quais registros de acesso (IP, data e hora) são guardados e por quanto tempo. O art. 15 do Marco Civil exige guarda por 6 meses.]
- **Solicitações de privacidade e consentimentos opcionais:** pedidos feitos na Central de Privacidade e escolhas de consentimento, com data e hora. Finalidade: atender aos direitos do titular e comprovar o consentimento. Base legal: cumprimento de obrigação legal (inciso II).

Não utilizamos os dados para publicidade, perfilamento comercial ou venda a terceiros.

## 3. Dados que tratamos como operadora, em nome das lojas

Conforme os recursos usados por cada loja, a Plataforma armazena:

- clientes: nome, CPF ou CNPJ, WhatsApp, e-mail, endereço, identificador e nome de usuário do Instagram, origem e observações;
- conversas: mensagens, fotos e arquivos trocados por WhatsApp e Instagram, com data e situação de entrega;
- vendas, reservas, recibos, contratos, crediário, recebimentos e avaliações de aparelhos;
- aparelhos: IMEI, número de série, fotos e histórico.

As finalidades e bases legais desses dados são definidas pela loja, como controladora.

## 4. Compartilhamento com terceiros

Compartilhamos dados somente com fornecedores necessários ao serviço, ou com aqueles que a loja escolhe integrar:

- **Infraestrutura:** Supabase (banco de dados, autenticação e arquivos) e Netlify (hospedagem e funções do servidor). [PENDENTE: confirmar a região dos servidores e se há transferência internacional de dados (art. 33 da LGPD), com o respectivo mecanismo.]
- **Fontes tipográficas:** as páginas carregam fontes do Google Fonts, o que envia ao Google o endereço IP e dados técnicos do navegador. [PENDENTE: avaliar hospedar as fontes no próprio servidor para eliminar esse envio.]
- **Integrações ativadas pela loja:** Meta (WhatsApp Cloud API e Instagram), Google (login e Google Contatos), Mercado Phone, Anthropic (assistente MLI AI Admin) e Pushcut (alertas no celular). Os detalhes estão na Política de Integrações com Terceiros.
- **Autoridades:** quando houver obrigação legal ou ordem judicial.

## 5. Armazenamento local no navegador

A Plataforma não usa cookies de publicidade nem de análise. Ela guarda no navegador apenas o necessário para funcionar (sessão de login, loja selecionada e tema claro ou escuro), conforme a Política de Cookies.

## 6. Por quanto tempo guardamos

- Dados da conta: enquanto a conta existir e, depois, pelo prazo necessário para cumprir obrigações legais e exercer direitos.
- Registros de aceite e de auditoria: [PENDENTE: definir o prazo de guarda, considerando os prazos prescricionais aplicáveis.]
- Dados das lojas: enquanto o contrato estiver vigente e pelo prazo previsto no DPA após o encerramento. [PENDENTE: definir o prazo e o procedimento de devolução e eliminação.]

A Plataforma não possui hoje rotina automática de eliminação. As eliminações são feitas sob solicitação, após análise das obrigações de guarda.

## 7. Direitos do titular

Nos termos do art. 18 da LGPD, o titular pode solicitar: confirmação da existência de tratamento; acesso aos dados; correção de dados incompletos, inexatos ou desatualizados; anonimização, bloqueio ou eliminação de dados desnecessários, excessivos ou tratados em desconformidade; portabilidade; eliminação dos dados tratados com consentimento; informação sobre compartilhamento; e revogação do consentimento.

Usuários com conta podem fazer esses pedidos na **Central de Privacidade**, dentro do sistema, que também permite baixar uma cópia dos dados da própria conta. Também é possível escrever para {{email_privacidade}}.

Pedidos de eliminação são analisados considerando as obrigações legais de guarda, como registros fiscais, financeiros e de aceite, que podem precisar ser mantidos (art. 16 da LGPD).

## 8. Encarregado pelo tratamento de dados (DPO)

Encarregado: {{encarregado_nome}}. Contato: {{email_privacidade}}.

## 9. Segurança

As medidas adotadas estão descritas na Política de Segurança da Informação. Incidentes de segurança que possam acarretar risco ou dano relevante aos titulares serão comunicados à ANPD e aos titulares, nos termos do art. 48 da LGPD.

## 10. Crianças e adolescentes

A Plataforma é destinada a uso profissional e não é direcionada a menores de 18 anos.

## 11. Alterações

Esta Política pode ser atualizada. A versão vigente fica na Central Jurídica, com a data de vigência e o histórico de versões.$doc$, 'Minuta inicial gerada a partir do funcionamento do sistema (requer revisão jurídica).', true FROM d;

WITH d AS (
  INSERT INTO public.legal_documents (slug, title, summary, sort_order, acceptance_kind, audience)
  VALUES ('contrato-saas', 'Contrato de Licenciamento de Software como Serviço (SaaS)', 'Licença de uso do software para a loja contratante.', 30, 'aceite', 'proprietarios') RETURNING id
)
INSERT INTO public.legal_document_versions (document_id, version_number, title, content, change_summary, requires_reacceptance)
SELECT d.id, 1, 'Contrato de Licenciamento de Software como Serviço (SaaS)', $doc$[PENDENTE: minuta elaborada a partir do funcionamento atual do sistema. Exige revisão e aprovação por advogado antes da publicação. Remova este aviso somente depois da revisão.]

Versão vigente a partir de {{data_vigencia}}.

## 1. Partes

- **Licenciante:** {{razao_social}}, nome comercial {{nome_comercial}}, CNPJ {{cnpj}}, com sede em {{endereco}}.
- **Licenciada:** a pessoa física ou jurídica identificada no cadastro da loja na Plataforma, representada pelo usuário proprietário que aceita este Contrato eletronicamente.

## 2. Objeto

1. Licença de uso, não exclusiva, intransferível e por prazo determinado pela assinatura, do software MLI Gestão, acessado pela internet, sem instalação local e sem cessão do código-fonte.
2. As funcionalidades incluídas são as do plano contratado, descritas na Plataforma no momento da contratação.
3. Integrações com serviços de terceiros dependem de contas e autorizações da própria Licenciada e seguem a Política de Integrações com Terceiros.

## 3. Planos, limites e preço

1. O preço mensal e o limite de usuários são os do plano vigente no momento da adesão. Esses valores ficam registrados na assinatura da loja e não mudam automaticamente quando a tabela de planos é alterada para novas adesões.
2. Condições de pagamento, reajuste, inadimplência e cancelamento estão na Política de Pagamento e Cancelamento, que integra este Contrato.
3. [PENDENTE: definir índice e periodicidade de reajuste anual, se houver.]

## 4. Períodos de teste e cortesia

A Licenciante pode conceder período de teste ou cortesia por prazo determinado, sem cobrança. Encerrado o prazo sem contratação de plano pago, o acesso é suspenso e os dados permanecem guardados conforme a cláusula 8.

## 5. Obrigações da Licenciante

1. Disponibilizar a Plataforma conforme o plano contratado, observado o item 8 dos Termos de Uso.
2. Manter as medidas de segurança descritas na Política de Segurança da Informação.
3. Tratar os dados da Licenciada como operadora, conforme o Acordo de Tratamento de Dados (DPA).
4. Prestar suporte pelos canais informados. [PENDENTE: definir canais, horários e prazos de atendimento do suporte.]

## 6. Obrigações da Licenciada

1. Pagar os valores contratados nas datas de vencimento.
2. Gerir os acessos de sua equipe, concedendo apenas as permissões necessárias e desativando membros desligados.
3. Usar a Plataforma conforme os Termos de Uso e a Política de Uso Aceitável.
4. Responder, como controladora, pelo tratamento dos dados pessoais de seus clientes, colaboradores e fornecedores inseridos na Plataforma.
5. Cumprir suas obrigações fiscais, inclusive emissão de documentos fiscais, que não são realizadas pela Plataforma.

## 7. Propriedade dos dados e portabilidade

Os dados inseridos pela Licenciada pertencem a ela. [PENDENTE: definir formato e prazo para exportação dos dados da loja ao fim do contrato. Hoje a Plataforma não tem exportação completa da loja em um clique; a exportação pode ser feita sob solicitação.]

## 8. Vigência, suspensão e rescisão

1. O Contrato vigora enquanto houver assinatura ativa, teste ou cortesia, e renova-se automaticamente a cada período, salvo cancelamento da renovação.
2. O acesso pode ser suspenso por inadimplência, término de teste ou cortesia, ou violação contratual. Os dados permanecem guardados durante a suspensão.
3. Após o encerramento, os dados serão mantidos por [PENDENTE: prazo] para eventual reativação ou exportação e, depois, eliminados ou anonimizados, ressalvadas as obrigações legais de guarda.

## 9. Confidencialidade

As partes manterão sigilo sobre as informações confidenciais a que tiverem acesso em razão deste Contrato, durante sua vigência e por [PENDENTE: prazo] após o término.

## 10. Responsabilidade

[PENDENTE: limitação de responsabilidade, teto indenizatório e exclusões, a definir com o advogado.]

## 11. Disposições gerais

1. Este Contrato é celebrado eletronicamente. O aceite fica registrado com data, hora, versão do documento e cópia integral do texto aceito.
2. A tolerância a descumprimentos não implica renúncia de direitos.
3. Fica eleito o foro da comarca de {{foro}}.$doc$, 'Minuta inicial gerada a partir do funcionamento do sistema (requer revisão jurídica).', true FROM d;

WITH d AS (
  INSERT INTO public.legal_documents (slug, title, summary, sort_order, acceptance_kind, audience)
  VALUES ('pagamento-e-cancelamento', 'Política de Pagamento e Cancelamento', 'Planos, cobrança, suspensão e cancelamento.', 40, 'aceite', 'proprietarios') RETURNING id
)
INSERT INTO public.legal_document_versions (document_id, version_number, title, content, change_summary, requires_reacceptance)
SELECT d.id, 1, 'Política de Pagamento e Cancelamento', $doc$[PENDENTE: minuta elaborada a partir do funcionamento atual do sistema. Exige revisão e aprovação por advogado antes da publicação. Remova este aviso somente depois da revisão.]

Versão vigente a partir de {{data_vigencia}}.

## 1. Planos e valores

1. Os planos, seus valores mensais e limites de usuários são definidos pela {{nome_comercial}} e informados no momento da contratação.
2. O valor e o limite de usuários contratados ficam registrados na assinatura da loja. Alterações na tabela de planos valem apenas para novas adesões.
3. Ao atingir o limite de usuários do plano, novos convites de equipe são recusados até a mudança de plano.

## 2. Forma de pagamento

[PENDENTE: a Plataforma ainda não possui pagamento online integrado. Definir meios de pagamento aceitos (boleto, Pix, cartão), data de vencimento, emissão de nota fiscal do serviço e se a cobrança é antecipada ou posterior.]

## 3. Atraso e suspensão

1. Em caso de atraso, a assinatura pode ser marcada como "pagamento atrasado" e, depois do prazo de [PENDENTE: prazo de tolerância], o acesso da loja pode ser suspenso.
2. [PENDENTE: definir multa e juros de mora, se aplicáveis.]
3. Durante a suspensão, os dados da loja permanecem guardados e voltam a ficar disponíveis após a regularização.

## 4. Teste gratuito e cortesia

1. Períodos de teste e cortesia têm prazo determinado e não geram cobrança.
2. Ao fim do prazo, o acesso é suspenso se não houver plano pago contratado. Não há cobrança automática ao final do teste. [PENDENTE: confirmar.]

## 5. Cancelamento pela loja

1. O proprietário pode solicitar o cancelamento da renovação a qualquer momento pelo canal {{email_juridico}}. [PENDENTE: a Plataforma não tem botão de cancelamento; definir o canal e se haverá cancelamento pela própria interface.]
2. O cancelamento da renovação mantém o acesso até o fim do período já pago.
3. [PENDENTE: definir regras de reembolso de períodos pagos e não utilizados.]

## 6. Direito de arrependimento

Quando a contratação for feita por consumidor fora do estabelecimento comercial, aplica-se o direito de arrependimento em 7 dias previsto no art. 49 do Código de Defesa do Consumidor, com devolução dos valores pagos. [PENDENTE: o advogado deve avaliar a aplicabilidade do CDC à contratação por lojas (relação empresarial).]

## 7. Cancelamento pela {{nome_comercial}}

A assinatura pode ser encerrada por violação dos Termos de Uso ou da Política de Uso Aceitável, com aviso prévio de [PENDENTE: prazo], salvo em casos graves que exijam suspensão imediata.

## 8. Dados após o cancelamento

O destino dos dados após o encerramento segue o Contrato de Licenciamento SaaS e o Acordo de Tratamento de Dados.$doc$, 'Minuta inicial gerada a partir do funcionamento do sistema (requer revisão jurídica).', true FROM d;

WITH d AS (
  INSERT INTO public.legal_documents (slug, title, summary, sort_order, acceptance_kind, audience)
  VALUES ('politica-de-cookies', 'Política de Cookies e Tecnologias Semelhantes', 'Armazenamento no navegador e tecnologias usadas.', 50, 'nenhum', 'todos') RETURNING id
)
INSERT INTO public.legal_document_versions (document_id, version_number, title, content, change_summary, requires_reacceptance)
SELECT d.id, 1, 'Política de Cookies e Tecnologias Semelhantes', $doc$[PENDENTE: minuta elaborada a partir do funcionamento atual do sistema. Exige revisão e aprovação por advogado antes da publicação. Remova este aviso somente depois da revisão.]

Versão vigente a partir de {{data_vigencia}}.

## 1. Resumo

O MLI Gestão **não usa cookies** e não usa tecnologias de publicidade, de análise de audiência ou de rastreamento entre sites. Por isso não há escolhas de cookies opcionais a fazer.

A Plataforma usa apenas o armazenamento local do navegador (localStorage e sessionStorage) para funcionar. Esses dados ficam no seu aparelho e não são usados para identificá-lo para fins de publicidade.

## 2. Armazenamento local estritamente necessário

- **Sessão de login** (localStorage, chave iniciada por "sb-" e terminada em "-auth-token"): mantém você conectado e renova o acesso com segurança. É apagada ao sair da conta.
- **Loja selecionada** (localStorage, "mli.store"): lembra qual loja você estava usando, para quem participa de mais de uma. É apagada ao sair da conta.
- **Destino após o login** (sessionStorage, "mli.auth.redirect"): leva você de volta à página que estava abrindo, como um convite. Some ao fechar a aba.
- **Redefinição de senha** (sessionStorage, "mli.auth.recovery"): garante que o link de redefinição leve à tela de nova senha. Some ao fechar a aba ou ao concluir.

## 3. Preferência de funcionamento

- **Tema claro ou escuro** (localStorage, "mli.theme"): guarda a aparência escolhida por você. Só é gravado quando você troca o tema.

## 4. Conteúdo de terceiros carregado pelas páginas

- **Google Fonts:** as fontes tipográficas são carregadas dos servidores do Google, que recebem o endereço IP e dados técnicos do navegador. O Google não grava cookies por esse carregamento. [PENDENTE: avaliar hospedar as fontes no próprio servidor.]
- **Login com Google:** ao escolher "Continuar com Google", você é levado à página do Google, que aplica a política de cookies dele.

## 5. Como controlar

Você pode apagar o armazenamento local nas configurações do navegador. Ao fazer isso, será desconectado e precisará entrar novamente.

## 6. Mudanças

Se a Plataforma passar a usar cookies ou tecnologias opcionais, como ferramentas de análise, esta Política será atualizada e essas tecnologias só serão carregadas depois do seu consentimento, com as opções de aceitar todos, rejeitar os opcionais ou personalizar.$doc$, 'Minuta inicial gerada a partir do funcionamento do sistema (requer revisão jurídica).', true FROM d;

WITH d AS (
  INSERT INTO public.legal_documents (slug, title, summary, sort_order, acceptance_kind, audience)
  VALUES ('dpa', 'Acordo de Tratamento de Dados Pessoais (DPA)', 'Tratamento dos dados que a loja insere na plataforma.', 60, 'aceite', 'proprietarios') RETURNING id
)
INSERT INTO public.legal_document_versions (document_id, version_number, title, content, change_summary, requires_reacceptance)
SELECT d.id, 1, 'Acordo de Tratamento de Dados Pessoais (DPA)', $doc$[PENDENTE: minuta elaborada a partir do funcionamento atual do sistema. Exige revisão e aprovação por advogado antes da publicação. Remova este aviso somente depois da revisão.]

Versão vigente a partir de {{data_vigencia}}.

Este Acordo integra o Contrato de Licenciamento SaaS e regula o tratamento de dados pessoais que a loja (**Controladora**) insere ou recebe na Plataforma MLI Gestão, operada por {{razao_social}}, CNPJ {{cnpj}} (**Operadora**), nos termos dos arts. 37 a 40 da Lei nº 13.709/2018 (LGPD).

## 1. Objeto e instruções

1. A Operadora trata os dados pessoais somente para prestar o serviço contratado e conforme as instruções da Controladora, que consistem no uso das funcionalidades da Plataforma e nas configurações feitas pela própria Controladora.
2. A Operadora não usa esses dados para finalidades próprias, publicidade ou venda a terceiros.

## 2. Categorias de titulares e de dados

- **Titulares:** clientes, interessados (leads), fornecedores e colaboradores da Controladora.
- **Dados:** nome, CPF ou CNPJ, telefone e WhatsApp, e-mail, endereço, identificador e usuário do Instagram, conteúdo de mensagens e arquivos trocados nos canais conectados, histórico de compras, contratos, crediário, recebimentos, avaliações de aparelhos, IMEI e fotos de aparelhos.
- **Dados sensíveis:** a Plataforma não foi projetada para tratar dados pessoais sensíveis (art. 5º, II, da LGPD). A Controladora não deve inseri-los.

## 3. Responsabilidades da Controladora

1. Definir as finalidades e as bases legais do tratamento e informar os titulares.
2. Obter as autorizações necessárias para contatar clientes por WhatsApp e Instagram, observadas as regras desses serviços.
3. Conceder acesso à equipe somente na medida necessária, usando os perfis e as permissões da Plataforma.
4. Responder aos titulares, com apoio da Operadora quando necessário.

## 4. Responsabilidades da Operadora

1. Manter as medidas de segurança descritas na Política de Segurança da Informação, incluindo isolamento dos dados de cada loja no banco de dados.
2. Garantir que pessoas autorizadas a tratar os dados estejam sujeitas a confidencialidade.
3. Apoiar a Controladora no atendimento aos direitos dos titulares, em até [PENDENTE: prazo] após a solicitação.
4. Comunicar à Controladora incidentes de segurança que envolvam seus dados em até [PENDENTE: prazo, por exemplo 48 horas] após tomar conhecimento, com as informações disponíveis.
5. Não acessar o conteúdo operacional das lojas pelo painel administrativo da plataforma, que exibe apenas dados cadastrais e de assinatura. Acessos técnicos excepcionais, como suporte solicitado pela Controladora, serão registrados. [PENDENTE: definir procedimento formal de acesso para suporte.]

## 5. Suboperadores

A Controladora autoriza a contratação dos suboperadores abaixo, necessários ao serviço:

- **Supabase:** banco de dados, autenticação e armazenamento de arquivos.
- **Netlify:** hospedagem da aplicação e execução de funções do servidor.

Quando a Controladora ativa integrações, os dados também são enviados aos respectivos fornecedores, conforme a Política de Integrações com Terceiros: Meta (WhatsApp e Instagram), Google (Google Contatos), Mercado Phone, Anthropic (MLI AI Admin) e Pushcut (alertas de lead).

[PENDENTE: confirmar a localização dos servidores de cada suboperador e o mecanismo de transferência internacional (art. 33 da LGPD). Definir prazo de aviso prévio para inclusão de novos suboperadores e o direito de oposição da Controladora.]

## 6. Término do tratamento

Ao fim do Contrato, a Operadora manterá os dados por [PENDENTE: prazo] para eventual reativação ou exportação e, depois, os eliminará ou anonimizará, salvo quando a guarda for exigida por lei (art. 16 da LGPD).

## 7. Auditoria

A Operadora fornecerá as informações necessárias para demonstrar o cumprimento deste Acordo, mediante solicitação justificada e com antecedência razoável. [PENDENTE: definir forma e periodicidade.]

## 8. Responsabilidade

A responsabilidade das partes segue os arts. 42 a 45 da LGPD. [PENDENTE: cláusulas de responsabilidade e direito de regresso a definir com o advogado.]$doc$, 'Minuta inicial gerada a partir do funcionamento do sistema (requer revisão jurídica).', true FROM d;

WITH d AS (
  INSERT INTO public.legal_documents (slug, title, summary, sort_order, acceptance_kind, audience)
  VALUES ('uso-aceitavel', 'Política de Uso Aceitável', 'O que não é permitido fazer na plataforma.', 70, 'aceite', 'todos') RETURNING id
)
INSERT INTO public.legal_document_versions (document_id, version_number, title, content, change_summary, requires_reacceptance)
SELECT d.id, 1, 'Política de Uso Aceitável', $doc$[PENDENTE: minuta elaborada a partir do funcionamento atual do sistema. Exige revisão e aprovação por advogado antes da publicação. Remova este aviso somente depois da revisão.]

Versão vigente a partir de {{data_vigencia}}.

Esta Política complementa os Termos de Uso do MLI Gestão e vale para todos os usuários.

## 1. É proibido

1. Registrar ou comercializar aparelhos de origem ilícita, roubados, furtados ou com IMEI adulterado, ou usar a Plataforma para ocultar essa origem.
2. Inserir dados pessoais sem base legal, ou dados pessoais sensíveis que não sejam necessários.
3. Enviar mensagens em massa não solicitadas (spam), conteúdo enganoso, ofensivo, discriminatório ou ilegal pelos canais de WhatsApp e Instagram conectados.
4. Descumprir as políticas da Meta, do Google ou de outros serviços integrados.
5. Compartilhar senhas, criar contas para terceiros sem autorização ou tentar acessar lojas, contas ou dados de outros usuários.
6. Testar, contornar ou desativar mecanismos de segurança, fazer engenharia reversa, extrair dados de forma automatizada (scraping) ou sobrecarregar a Plataforma.
7. Usar o assistente MLI AI Admin para obter dados a que o usuário não tem permissão de acesso ou para fins ilícitos.
8. Inserir arquivos com vírus ou código malicioso.

## 2. Responsabilidade da loja pela equipe

O proprietário responde pelo uso feito pelos membros da equipe que convidar e deve desativar o acesso de quem deixar a loja.

## 3. Medidas em caso de violação

Conforme a gravidade, a {{nome_comercial}} poderá advertir, suspender o acesso de um usuário ou da loja, remover conteúdo ilícito e comunicar as autoridades competentes, observados os Termos de Uso e o direito de defesa.

## 4. Denúncias

Denúncias de uso indevido podem ser enviadas para {{email_juridico}}.$doc$, 'Minuta inicial gerada a partir do funcionamento do sistema (requer revisão jurídica).', true FROM d;

WITH d AS (
  INSERT INTO public.legal_documents (slug, title, summary, sort_order, acceptance_kind, audience)
  VALUES ('integracoes-terceiros', 'Política de Integrações com Terceiros', 'Dados trocados com WhatsApp, Instagram, Google e outros serviços.', 80, 'nenhum', 'todos') RETURNING id
)
INSERT INTO public.legal_document_versions (document_id, version_number, title, content, change_summary, requires_reacceptance)
SELECT d.id, 1, 'Política de Integrações com Terceiros', $doc$[PENDENTE: minuta elaborada a partir do funcionamento atual do sistema. Exige revisão e aprovação por advogado antes da publicação. Remova este aviso somente depois da revisão.]

Versão vigente a partir de {{data_vigencia}}.

## 1. Regras gerais

1. Integrações são opcionais. Cada loja decide se ativa, e a ativação é feita pelo proprietário, com a conta e a autorização da própria loja no serviço de terceiro.
2. Ao ativar uma integração, a loja autoriza o envio e o recebimento dos dados descritos abaixo e se obriga a cumprir os termos do serviço de terceiro.
3. Tokens e chaves de acesso ficam guardados somente no servidor, em áreas do banco sem acesso pelo navegador, e nunca são exibidos na tela.
4. A {{nome_comercial}} não se responsabiliza por indisponibilidade, mudanças de regras ou cobranças dos serviços de terceiros.
5. A loja pode desconectar a integração. Os dados já recebidos continuam na Plataforma até serem eliminados conforme a Política de Privacidade.

## 2. Integrações disponíveis

### WhatsApp (Meta – WhatsApp Cloud API)

- **O que faz:** recebe e envia mensagens do número de WhatsApp Business da loja e grava as conversas no Atendimento e no CRM.
- **Dados trocados:** número e nome de perfil do contato, conteúdo das mensagens, fotos e arquivos, situação de entrega e leitura.
- **Observação:** mensagens enviadas pelo aplicativo WhatsApp Business do celular da loja também são registradas. Novos contatos podem gerar automaticamente um cliente e uma oportunidade no CRM.

### Instagram Direct (Meta – API do Instagram)

- **O que faz:** recebe e responde mensagens diretas da conta profissional do Instagram da loja.
- **Dados trocados:** identificador e nome de usuário do contato, conteúdo das mensagens e situação de envio.

### Login com Google e Google Contatos

- **Login com Google:** permite entrar na Plataforma com a conta Google. Recebemos o e-mail e o identificador da conta.
- **Google Contatos (quando ativado pela loja):** salva na agenda Google da loja o nome e o telefone de contatos que escreveram no WhatsApp, para que a loja os reconheça. [PENDENTE: confirmar a disponibilização desta integração em produção.]

### Mercado Phone

- **O que faz:** importa vendas, estoque e clientes do sistema Mercado Phone da loja e, quando configurado, envia vendas registradas no MLI Gestão.
- **Dados trocados:** vendas, itens, aparelhos (IMEI), clientes (nome, documento, telefone) e formas de pagamento.

### MLI AI Admin (Anthropic – Claude)

- **O que faz:** assistente que responde perguntas sobre a loja e propõe alterações que só são executadas após aprovação humana.
- **Dados trocados:** as perguntas do usuário e os dados da loja que o assistente consulta para respondê-las, limitados às permissões do usuário. As conversas ficam registradas na Plataforma.
- [PENDENTE: confirmar a política de retenção e de uso de dados da Anthropic aplicável à conta contratada e a localização do processamento.]

### Alertas de lead (Pushcut)

- **O que faz:** envia ao celular do responsável um alerta quando uma conversa de WhatsApp fica sem resposta.
- **Dados trocados:** nome do cliente cadastrado ou o número de WhatsApp do contato e o tempo de espera.

## 3. Ferramentas locais

A leitura de PDFs e o reconhecimento de texto em imagens (OCR) usados nas importações e no ocultamento de IMEI em fotos acontecem no próprio navegador. Os arquivos não são enviados a terceiros para esse processamento.$doc$, 'Minuta inicial gerada a partir do funcionamento do sistema (requer revisão jurídica).', true FROM d;

WITH d AS (
  INSERT INTO public.legal_documents (slug, title, summary, sort_order, acceptance_kind, audience)
  VALUES ('seguranca-da-informacao', 'Política de Segurança da Informação', 'Medidas de segurança adotadas na plataforma.', 90, 'nenhum', 'todos') RETURNING id
)
INSERT INTO public.legal_document_versions (document_id, version_number, title, content, change_summary, requires_reacceptance)
SELECT d.id, 1, 'Política de Segurança da Informação', $doc$[PENDENTE: minuta elaborada a partir do funcionamento atual do sistema. Exige revisão e aprovação por advogado e pelo responsável técnico antes da publicação. Remova este aviso somente depois da revisão.]

Versão vigente a partir de {{data_vigencia}}.

Esta Política descreve as medidas técnicas e administrativas adotadas no MLI Gestão (art. 46 da LGPD). Ela descreve apenas medidas efetivamente implementadas. Os itens ainda não definidos estão indicados como pendentes.

## 1. Isolamento entre lojas

1. Cada registro de dados operacionais é vinculado a uma loja.
2. O acesso é controlado por políticas de segurança no próprio banco de dados (Row Level Security). Um usuário só lê e altera dados das lojas de que participa, independentemente da tela usada.
3. Operações críticas, como vendas, recebimentos, convites, mudanças de perfil e exclusões, passam por funções do servidor que conferem a permissão do usuário antes de gravar.

## 2. Controle de acesso por perfil

1. Perfis: proprietário, gerente e vendedor, com permissões individuais (custos, financeiro, estoque, vendas, equipe, atendimento, entre outras).
2. O perfil vendedor acessa apenas o atendimento e a sua parte do CRM.
3. Membros desligados podem ser desativados, perdendo o acesso sem apagar o histórico.
4. O painel administrativo da plataforma é restrito a administradores autorizados e não exibe estoque, clientes ou financeiro das lojas.

## 3. Autenticação

1. A autenticação é feita pelo provedor Supabase Auth, por senha (a tela de cadastro exige no mínimo 8 caracteres), link de acesso por e-mail ou conta Google. [PENDENTE: configurar o mesmo mínimo de 8 caracteres no provedor de autenticação, que hoje só é verificado na tela.]
2. Senhas não são armazenadas em texto legível.
3. [PENDENTE: a autenticação em dois fatores (MFA) e a verificação de senhas vazadas ainda não estão ativadas. Avaliar a ativação.]

## 4. Credenciais de integrações

1. Tokens e chaves de integrações ficam somente no servidor: em variáveis de ambiente ou em tabelas sem acesso pelo navegador.
2. As notificações recebidas da Meta (webhooks) têm a assinatura verificada antes de serem processadas.
3. As autorizações por OAuth (Instagram e Google) usam um parâmetro de estado assinado e com validade curta.

## 5. Arquivos

Fotos de aparelhos, documentos das vendas e mídias de conversas ficam em áreas privadas de armazenamento e são exibidos apenas por links temporários, depois da verificação de permissão. As imagens dos cartões de produto compartilhados por link público ficam em área pública e não contêm custo, IMEI ou dados do cliente.

## 6. Registros e auditoria

1. Ações sensíveis ficam registradas em trilhas de auditoria: exclusão e arquivamento de itens de estoque, desativação de membros, mudanças de perfil, ações do administrador da plataforma e operações de importação.
2. Os aceites dos documentos jurídicos ficam registrados com cópia imutável do texto aceito.
3. [PENDENTE: definir o prazo de guarda dos registros e confirmar a guarda dos registros de acesso por 6 meses (art. 15 do Marco Civil da Internet) junto ao provedor de infraestrutura.]

## 7. Transmissão e armazenamento

1. O acesso à Plataforma e às APIs é feito por conexão criptografada (HTTPS).
2. [PENDENTE: confirmar com o Supabase a criptografia em repouso, a frequência e a retenção de backups e a região dos servidores do plano contratado.]

## 8. Desenvolvimento

Alterações no banco de dados são feitas por migrações versionadas e revisadas. Funções privilegiadas do banco têm o caminho de busca (search_path) fixado. [PENDENTE: definir a política de revisão de código e de atualização de dependências.]

## 9. Incidentes de segurança

1. Suspeitas de incidente devem ser comunicadas para {{email_privacidade}}.
2. Incidentes que possam acarretar risco ou dano relevante aos titulares serão comunicados à ANPD e aos titulares (art. 48 da LGPD), e às lojas afetadas, conforme o Acordo de Tratamento de Dados.
3. [PENDENTE: definir o plano de resposta a incidentes, com responsáveis e prazos internos.]

## 10. Responsável

Responsável pela segurança da informação: [PENDENTE: nome e cargo]. Encarregado de dados: {{encarregado_nome}}.$doc$, 'Minuta inicial gerada a partir do funcionamento do sistema (requer revisão jurídica).', true FROM d;
