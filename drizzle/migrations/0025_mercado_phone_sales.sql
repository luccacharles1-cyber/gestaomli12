-- Mercado Phone: situação da sincronização de cada venda do Gestão MLI com o Mercado Phone.
-- Uma linha por venda (sale_id é a chave): impede dois lançamentos da mesma venda. O id remoto também é único.
-- Só o servidor (service role) grava; membros da loja apenas leem a situação.
CREATE TABLE public.mercado_phone_sales (
  sale_id uuid PRIMARY KEY REFERENCES public.sales(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','enviando','sincronizada','erro','incerta')),
  remote_id bigint UNIQUE,
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  payload jsonb,
  simulated boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  synced_at timestamptz,
  CHECK (status <> 'sincronizada' OR remote_id IS NOT NULL)
);
CREATE INDEX mercado_phone_sales_store ON public.mercado_phone_sales (store_id, status);
GRANT SELECT ON public.mercado_phone_sales TO authenticated;
GRANT ALL ON public.mercado_phone_sales TO service_role;
ALTER TABLE public.mercado_phone_sales ENABLE ROW LEVEL SECURITY;
CREATE POLICY "members read mercado phone sales" ON public.mercado_phone_sales FOR SELECT TO authenticated
  USING (public.is_store_member(store_id));

-- Reserva atômica do envio: só um processo passa para "enviando" (status em _from, ou "enviando" parado).
CREATE OR REPLACE FUNCTION public.mercado_phone_claim(_sale_id uuid, _from text[], _stale_before timestamptz)
RETURNS SETOF public.mercado_phone_sales LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  UPDATE mercado_phone_sales SET status = 'enviando', updated_at = now()
   WHERE sale_id = _sale_id AND (status = ANY(_from) OR (status = 'enviando' AND updated_at < _stale_before))
  RETURNING *
$$;
REVOKE ALL ON FUNCTION public.mercado_phone_claim(uuid, text[], timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mercado_phone_claim(uuid, text[], timestamptz) TO service_role;
