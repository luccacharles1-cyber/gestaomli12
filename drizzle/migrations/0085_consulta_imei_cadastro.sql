-- Consulta paga de IMEI no "Cadastrar aparelho": guarda o resultado por loja (o mesmo IMEI não é cobrado de novo)
-- e limita a 50 consultas novas por loja por dia. Só funções do banco leem e gravam; não altera nenhuma tabela existente.
CREATE TABLE public.imei_lookups (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  imei text NOT NULL CHECK (imei ~ '^[0-9]{15}$'),
  status text NOT NULL DEFAULT 'consultando' CHECK (status IN ('consultando', 'pendente', 'pronto', 'erro')),
  check_id text,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  attempts integer NOT NULL DEFAULT 1,
  day date NOT NULL,
  requested_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, imei)
);
CREATE INDEX imei_lookups_day_idx ON public.imei_lookups (store_id, day);
ALTER TABLE public.imei_lookups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.imei_lookups FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.imei_lookups TO service_role;

/** Reserva a consulta. state: pronto (usa o cache) | em_andamento | limite | consultar (com check_id = retomar sem cobrar). */
CREATE FUNCTION public.imei_lookup_begin(_store_id uuid, _imei text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE l imei_lookups%ROWTYPE; used bigint; d date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(has_store_permission(_store_id, 'manage_inventory'), false) THEN
    RAISE EXCEPTION 'Sem permissão para cadastrar aparelhos.'; END IF;
  IF _imei IS NULL OR _imei !~ '^[0-9]{15}$' THEN RAISE EXCEPTION 'IMEI inválido.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('imei_lookup:' || _store_id::text, 0));
  SELECT * INTO l FROM imei_lookups WHERE store_id = _store_id AND imei = _imei;
  IF l.status = 'pronto' THEN RETURN jsonb_build_object('state', 'pronto', 'result', l.result); END IF;
  IF l.status = 'consultando' AND l.updated_at > now() - interval '1 minute' THEN RETURN jsonb_build_object('state', 'em_andamento'); END IF;
  -- Consulta já criada no serviço: só lê o resultado, sem nova cobrança.
  IF l.check_id IS NOT NULL THEN
    UPDATE imei_lookups SET status = 'consultando', updated_at = now() WHERE store_id = _store_id AND imei = _imei;
    RETURN jsonb_build_object('state', 'consultar', 'check_id', l.check_id);
  END IF;
  SELECT coalesce(sum(attempts), 0) INTO used FROM imei_lookups WHERE store_id = _store_id AND day = d;
  IF used >= 50 THEN RETURN jsonb_build_object('state', 'limite'); END IF;
  INSERT INTO imei_lookups (store_id, imei, day, requested_by) VALUES (_store_id, _imei, d, auth.uid())
    ON CONFLICT (store_id, imei) DO UPDATE SET status = 'consultando', updated_at = now(), requested_by = auth.uid(),
      attempts = CASE WHEN imei_lookups.day = d THEN imei_lookups.attempts + 1 ELSE 1 END, day = d;
  RETURN jsonb_build_object('state', 'consultar', 'check_id', NULL);
END $$;
REVOKE ALL ON FUNCTION public.imei_lookup_begin(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.imei_lookup_begin(uuid, text) TO authenticated;

/** Guarda o resultado (só o servidor). */
CREATE FUNCTION public.imei_lookup_finish(_store_id uuid, _imei text, _status text, _check_id text, _result jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  UPDATE imei_lookups SET status = _status, check_id = nullif(_check_id, ''), result = coalesce(_result, '{}'::jsonb), updated_at = now()
   WHERE store_id = _store_id AND imei = _imei AND status = 'consultando';
$$;
REVOKE ALL ON FUNCTION public.imei_lookup_finish(uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.imei_lookup_finish(uuid, text, text, text, jsonb) TO service_role;
