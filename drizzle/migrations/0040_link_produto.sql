-- Link público do produto para o WhatsApp mostrar a prévia (imagem do cartão, modelo e preço).
-- O cartão é uma imagem já pronta (só dados comerciais) guardada no bucket público "share-cards" em
-- {store_id}/{arquivo}.png. O link guarda uma cópia dos dados comerciais do momento do envio; nunca custo,
-- fornecedor, IMEI ou observações internas. A página pública lê só por get_device_share(token).

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('share-cards', 'share-cards', true, 3145728, ARRAY['image/png'])
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "members upload share cards" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'share-cards' AND public.is_store_member(public.safe_uuid((storage.foldername(name))[1])));

CREATE TABLE public.device_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token text NOT NULL UNIQUE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  title text NOT NULL,
  details text,
  price numeric(12,2) CHECK (price IS NULL OR price > 0),
  image_path text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX device_shares_device ON public.device_shares (device_id, created_at DESC);
GRANT SELECT ON public.device_shares TO authenticated;
GRANT ALL ON public.device_shares TO service_role;
ALTER TABLE public.device_shares ENABLE ROW LEVEL SECURITY;
CREATE POLICY "members read device shares" ON public.device_shares FOR SELECT TO authenticated USING (public.is_store_member(store_id));

-- Cria o link (qualquer membro da loja do aparelho). O preço do link é o informado na hora do envio.
CREATE OR REPLACE FUNCTION public.create_device_share(_device_id uuid, _price numeric, _image_path text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE d devices%ROWTYPE; tok text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT * INTO d FROM devices WHERE id = _device_id;
  IF NOT FOUND OR NOT is_store_member(d.store_id) THEN RAISE EXCEPTION 'Aparelho não encontrado.'; END IF;
  IF _image_path IS NOT NULL AND split_part(_image_path, '/', 1) <> d.store_id::text THEN RAISE EXCEPTION 'Imagem inválida.'; END IF;
  IF _price IS NOT NULL AND _price <= 0 THEN _price := NULL; END IF;
  tok := replace(gen_random_uuid()::text, '-', '');
  INSERT INTO device_shares (token, store_id, device_id, title, details, price, image_path, created_by)
  VALUES (tok, d.store_id, d.id, btrim(concat_ws(' ', d.model, d.storage)),
          nullif(concat_ws(' · ', d.color, CASE WHEN d.condition = 'novo' THEN 'Novo' ELSE 'Seminovo' END,
                           CASE WHEN d.battery_health IS NOT NULL THEN 'Bateria ' || d.battery_health || '%' END), ''),
          round(_price, 2), _image_path, auth.uid());
  RETURN tok;
END $$;

-- Leitura pública do link (página do produto e prévia do WhatsApp). Só dados comerciais e o contato da loja.
CREATE OR REPLACE FUNCTION public.get_device_share(_token text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'title', s.title, 'details', s.details, 'price', s.price, 'image_path', s.image_path, 'created_at', s.created_at,
    'store_name', st.name, 'store_phone', st.phone,
    'available', d.status IN ('disponivel', 'reservado') AND d.archived_at IS NULL)
  FROM device_shares s JOIN stores st ON st.id = s.store_id JOIN devices d ON d.id = s.device_id
  WHERE s.token = _token AND s.revoked_at IS NULL;
$$;

REVOKE ALL ON FUNCTION public.create_device_share(uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_device_share(uuid, numeric, text) TO authenticated;
REVOKE ALL ON FUNCTION public.get_device_share(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_device_share(text) TO anon, authenticated;
