-- MDM × NinjaOne (somente leitura). Credenciais da NinjaOne ficam só nas variáveis de ambiente do servidor;
-- aqui guardamos apenas qual organização da NinjaOne foi vinculada a qual loja, e por qual conta.
--   * Vínculo e leitura só para quem tem a cortesia do MDM na loja (mdm_is_complimentary: ID estável da conta com
--     e-mail confirmado + proprietário ativo da loja). Nenhum outro usuário lê o vínculo nem os dispositivos.
--   * A organização é escolhida explicitamente pelo usuário; o servidor confere na API que ela existe antes de gravar.
--   * Nenhum comando é enviado aos dispositivos nesta etapa.

CREATE TABLE public.mdm_ninjaone_links (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  organization_id bigint NOT NULL CHECK (organization_id > 0),
  organization_name text NOT NULL CHECK (length(organization_name) BETWEEN 1 AND 300),
  linked_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mdm_ninjaone_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mdm_ninjaone_links FROM anon, authenticated;

-- Vínculo atual (null = nenhum). Recusa quem não tem a cortesia nesta loja.
CREATE OR REPLACE FUNCTION public.mdm_ninjaone_link_get(_store_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE l mdm_ninjaone_links;
BEGIN
  IF NOT public.mdm_is_complimentary(_store_id) THEN RAISE EXCEPTION 'Sem acesso à integração NinjaOne desta loja.'; END IF;
  SELECT * INTO l FROM mdm_ninjaone_links WHERE store_id = _store_id AND user_id = auth.uid();
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('organization_id', l.organization_id, 'organization_name', l.organization_name, 'linked_at', l.linked_at);
END $$;

-- Gravar a organização escolhida (o servidor já conferiu na API que ela existe e é visível às credenciais).
CREATE OR REPLACE FUNCTION public.mdm_ninjaone_link_set(_store_id uuid, _organization_id bigint, _organization_name text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _n text := left(btrim(coalesce(_organization_name, '')), 300); _other uuid;
BEGIN
  IF NOT public.mdm_is_complimentary(_store_id) THEN RAISE EXCEPTION 'Sem acesso à integração NinjaOne desta loja.'; END IF;
  IF _organization_id IS NULL OR _organization_id <= 0 THEN RAISE EXCEPTION 'Organização inválida.'; END IF;
  IF _n = '' THEN RAISE EXCEPTION 'Organização sem nome.'; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  SELECT user_id INTO _other FROM mdm_ninjaone_links WHERE store_id = _store_id;
  IF _other IS NOT NULL AND _other <> auth.uid() THEN RAISE EXCEPTION 'Esta loja já está vinculada por outra conta.'; END IF;
  INSERT INTO mdm_ninjaone_links (store_id, user_id, organization_id, organization_name, linked_at)
  VALUES (_store_id, auth.uid(), _organization_id, _n, now())
  ON CONFLICT (store_id) DO UPDATE SET organization_id = EXCLUDED.organization_id, organization_name = EXCLUDED.organization_name,
    linked_at = now();
  PERFORM public.mdm_log(_store_id, 'ninjaone_vinculado', 'loja', _store_id, ARRAY['organization_id'], NULL);
END $$;

REVOKE ALL ON FUNCTION public.mdm_ninjaone_link_get(uuid), public.mdm_ninjaone_link_set(uuid, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mdm_ninjaone_link_get(uuid), public.mdm_ninjaone_link_set(uuid, bigint, text) TO authenticated;
