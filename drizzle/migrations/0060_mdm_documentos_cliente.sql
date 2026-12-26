-- MDM: arquivos do cliente (foto do documento, cliente segurando o documento, comprovantes bancários por mês).
--   * Bucket privado próprio: store-files é legível por qualquer membro da loja e não serve para estes dados.
--   * Enviar exige mdm_clients; abrir exige mdm_full_data; excluir exige os dois.
--   * O navegador só tem INSERT no bucket. Abrir e excluir passam pelo servidor, que chama as funções abaixo
--     (permissão + registro em mdm_activity) antes de gerar o link temporário ou apagar o arquivo.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('client-documents', 'client-documents', false, 10485760, ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE TABLE public.mdm_client_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('documento', 'selfie_documento', 'comprovante_bancario')),
  ref_month date,
  path text NOT NULL UNIQUE,
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  mime text NOT NULL,
  size_bytes bigint NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'comprovante_bancario') = (ref_month IS NOT NULL)),
  CHECK (ref_month IS NULL OR extract(day FROM ref_month) = 1)
);
CREATE INDEX mdm_client_files_client ON public.mdm_client_files (client_id, kind, ref_month);
CREATE INDEX mdm_client_files_store ON public.mdm_client_files (store_id);
ALTER TABLE public.mdm_client_files ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mdm_client_files FROM anon, authenticated;
GRANT ALL ON public.mdm_client_files TO service_role;

-- Caminho {loja}/{cliente}/{uuid}.{ext}: o cliente precisa ser da loja e quem envia precisa da permissão.
CREATE FUNCTION public.mdm_client_file_can_upload(_path text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _store uuid := public.safe_uuid(split_part(_path, '/', 1)); _client uuid := public.safe_uuid(split_part(_path, '/', 2));
BEGIN
  RETURN _store IS NOT NULL AND _client IS NOT NULL
    AND _path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$'
    AND public.has_store_permission(_store, 'mdm_clients')
    AND EXISTS (SELECT 1 FROM clients WHERE id = _client AND store_id = _store);
END $$;

CREATE POLICY "mdm upload client documents" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'client-documents' AND public.mdm_client_file_can_upload(name));

-- Registra o arquivo já enviado. Tamanho e tipo vêm do Storage, não do navegador.
CREATE FUNCTION public.mdm_client_file_attach(_path text, _kind text, _ref_month date, _filename text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _store uuid := public.safe_uuid(split_part(_path, '/', 1)); _client uuid := public.safe_uuid(split_part(_path, '/', 2));
  o record; _id uuid; _today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  _name text := left(coalesce(nullif(btrim(_filename), ''), 'arquivo'), 200);
BEGIN
  IF NOT coalesce(public.mdm_client_file_can_upload(_path), false) THEN RAISE EXCEPTION 'Sem permissão para enviar documentos deste cliente.'; END IF;
  IF _kind IS NULL OR _kind NOT IN ('documento', 'selfie_documento', 'comprovante_bancario') THEN RAISE EXCEPTION 'Tipo de documento inválido.'; END IF;
  IF _kind = 'comprovante_bancario' THEN
    IF _ref_month IS NULL OR extract(day FROM _ref_month) <> 1 OR _ref_month > _today OR _ref_month < _today - interval '13 months' THEN
      RAISE EXCEPTION 'Mês do comprovante inválido.'; END IF;
  ELSIF _ref_month IS NOT NULL THEN RAISE EXCEPTION 'Só o comprovante bancário tem mês de referência.'; END IF;
  SELECT (metadata->>'size')::bigint AS size, metadata->>'mimetype' AS mime INTO o FROM storage.objects
    WHERE bucket_id = 'client-documents' AND name = _path AND owner_id = auth.uid()::text;
  IF NOT FOUND THEN RAISE EXCEPTION 'Arquivo não encontrado. Envie de novo.'; END IF;
  IF o.mime IS NULL OR o.mime NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') OR coalesce(o.size, 0) NOT BETWEEN 1 AND 10485760 THEN
    RAISE EXCEPTION 'Arquivo inválido (foto ou PDF de até 10 MB).'; END IF;
  IF _kind = 'selfie_documento' AND o.mime = 'application/pdf' THEN RAISE EXCEPTION 'Envie uma foto do cliente segurando o documento.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mdm_client_files:' || _client::text, 0));
  IF (SELECT count(*) FROM mdm_client_files WHERE client_id = _client AND kind = _kind AND ref_month IS NOT DISTINCT FROM _ref_month) >= 10 THEN
    RAISE EXCEPTION 'Limite de 10 arquivos por item. Exclua um antes de enviar outro.'; END IF;
  INSERT INTO mdm_client_files (store_id, client_id, kind, ref_month, path, filename, mime, size_bytes, created_by)
  VALUES (_store, _client, _kind, _ref_month, _path, _name, o.mime, o.size, auth.uid()) RETURNING id INTO _id;
  PERFORM public.mdm_log(_store, 'documento_enviado', 'cliente', _client, ARRAY[_kind], to_char(_ref_month, 'MM/YYYY'));
  RETURN _id;
END $$;

-- O servidor só apaga um envio que não chegou a ser registrado se for de quem enviou.
CREATE FUNCTION public.mdm_client_file_can_discard(_path text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'client-documents' AND name = _path AND owner_id = auth.uid()::text)
    AND NOT EXISTS (SELECT 1 FROM mdm_client_files WHERE path = _path);
END $$;

-- Lista sem caminho: quem não tem dados completos vê que o documento existe, mas não abre.
CREATE FUNCTION public.mdm_client_files_list(_client_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _store uuid;
BEGIN
  SELECT store_id INTO _store FROM clients WHERE id = _client_id;
  IF _store IS NULL THEN RAISE EXCEPTION 'Cliente não encontrado.'; END IF;
  PERFORM public.mdm_require(_store, 'view');
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'kind', f.kind, 'ref_month', f.ref_month, 'filename', f.filename,
    'mime', f.mime, 'size', f.size_bytes, 'created_at', f.created_at) ORDER BY f.created_at) FROM mdm_client_files f WHERE f.client_id = _client_id), '[]');
END $$;

-- Autoriza abrir (registra quem abriu) ou excluir, e devolve o caminho para o servidor.
CREATE FUNCTION public.mdm_client_file_authorize(_file_id uuid, _purpose text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE f mdm_client_files;
BEGIN
  SELECT * INTO f FROM mdm_client_files WHERE id = _file_id;
  IF NOT FOUND OR NOT public.is_store_member(f.store_id) THEN RAISE EXCEPTION 'Documento não encontrado.'; END IF;
  PERFORM public.mdm_require(f.store_id, 'mdm_full_data');
  IF _purpose = 'excluir' THEN PERFORM public.mdm_require(f.store_id, 'mdm_clients');
  ELSIF _purpose = 'abrir' THEN
    PERFORM public.mdm_log(f.store_id, 'documento_aberto', 'cliente', f.client_id, ARRAY[f.kind], to_char(f.ref_month, 'MM/YYYY'));
  ELSE RAISE EXCEPTION 'Ação inválida.'; END IF;
  RETURN jsonb_build_object('path', f.path, 'mime', f.mime);
END $$;

-- Só tira o registro depois que o arquivo saiu do Storage, para não sobrar documento sem dono.
CREATE FUNCTION public.mdm_client_file_delete(_file_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE f mdm_client_files;
BEGIN
  SELECT * INTO f FROM mdm_client_files WHERE id = _file_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_store_member(f.store_id) THEN RAISE EXCEPTION 'Documento não encontrado.'; END IF;
  PERFORM public.mdm_require(f.store_id, 'mdm_full_data');
  PERFORM public.mdm_require(f.store_id, 'mdm_clients');
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'client-documents' AND name = f.path) THEN
    RAISE EXCEPTION 'O arquivo ainda não foi apagado. Tente de novo.'; END IF;
  DELETE FROM mdm_client_files WHERE id = f.id;
  PERFORM public.mdm_log(f.store_id, 'documento_excluido', 'cliente', f.client_id, ARRAY[f.kind], to_char(f.ref_month, 'MM/YYYY'));
END $$;

REVOKE ALL ON FUNCTION public.mdm_client_file_can_upload(text), public.mdm_client_file_attach(text, text, date, text),
  public.mdm_client_file_can_discard(text), public.mdm_client_files_list(uuid), public.mdm_client_file_authorize(uuid, text),
  public.mdm_client_file_delete(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mdm_client_file_can_upload(text), public.mdm_client_file_attach(text, text, date, text),
  public.mdm_client_file_can_discard(text), public.mdm_client_files_list(uuid), public.mdm_client_file_authorize(uuid, text),
  public.mdm_client_file_delete(uuid) TO authenticated;
