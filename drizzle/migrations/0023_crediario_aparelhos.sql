-- Crediário → Aparelhos: iPhones selecionados para a operação de crediário.
-- Reaproveita o cadastro do estoque (devices); não duplica aparelho.
-- Três status independentes:
--   op_status  (operação da loja): em_analise → liberado (apto para venda no crediário) → vendido; encerrado
--   mdm_state  (confirmado pelo provedor de MDM): nao_configurado | desconhecido | ativo | bloqueado
--   financeiro: vem do contrato (calculado nas parcelas, nunca gravado aqui)
-- "bloqueado" só pode ser gravado por uma confirmação do provedor (mdm_source = 'provedor').

CREATE TABLE public.credit_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  op_status text NOT NULL DEFAULT 'em_analise' CHECK (op_status IN ('em_analise','liberado','vendido','encerrado')),
  contract_id uuid REFERENCES public.credit_contracts(id),
  mdm_state text NOT NULL DEFAULT 'nao_configurado' CHECK (mdm_state IN ('nao_configurado','desconhecido','ativo','bloqueado')),
  mdm_source text CHECK (mdm_source IN ('provedor')),
  mdm_confirmed_at timestamptz,
  mdm_device_ref text,
  notes text,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (device_id),
  CHECK (mdm_state <> 'bloqueado' OR (mdm_source = 'provedor' AND mdm_confirmed_at IS NOT NULL))
);
CREATE INDEX credit_devices_store ON public.credit_devices (store_id, op_status);
CREATE INDEX credit_devices_contract ON public.credit_devices (contract_id);
GRANT SELECT ON public.credit_devices TO authenticated;
GRANT ALL ON public.credit_devices TO service_role;
ALTER TABLE public.credit_devices ENABLE ROW LEVEL SECURITY;
CREATE POLICY "finance viewers read credit devices" ON public.credit_devices FOR SELECT TO authenticated
  USING (public.has_store_permission(store_id, 'view_finance'));

CREATE TABLE public.credit_device_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  credit_device_id uuid NOT NULL REFERENCES public.credit_devices(id) ON DELETE CASCADE,
  event text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX credit_device_events_dev ON public.credit_device_events (credit_device_id, created_at);
GRANT SELECT ON public.credit_device_events TO authenticated;
GRANT ALL ON public.credit_device_events TO service_role;
ALTER TABLE public.credit_device_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "finance viewers read credit device events" ON public.credit_device_events FOR SELECT TO authenticated
  USING (public.has_store_permission(store_id, 'view_finance'));

-- Contrato de crediário (se houver) da venda em que o aparelho foi vendido.
CREATE OR REPLACE FUNCTION public.credit_contract_of_device(_device_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT c.id FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN credit_contracts c ON c.sale_id = s.id
   WHERE si.device_id = _device_id AND s.status = 'concluida' AND c.status <> 'cancelado'
   ORDER BY c.created_at DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.credit_contract_of_device(uuid) FROM PUBLIC, anon;

/** Cadastra (ou reaproveita) um iPhone do estoque na lista do crediário. Idempotente por aparelho. */
CREATE OR REPLACE FUNCTION public.credit_device_add(_device_id uuid, _note text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE d devices%ROWTYPE; cd uuid; ct uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT * INTO d FROM devices WHERE id = _device_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aparelho não encontrado.'; END IF;
  IF NOT has_store_permission(d.store_id, 'approve_credit') THEN RAISE EXCEPTION 'Sem permissão para gerenciar aparelhos do crediário.'; END IF;
  IF d.category <> 'iPhone' THEN RAISE EXCEPTION 'Só iPhones entram na operação de crediário.'; END IF;
  IF d.status = 'devolvido_fornecedor' THEN RAISE EXCEPTION 'Aparelho devolvido ao fornecedor.'; END IF;
  SELECT id INTO cd FROM credit_devices WHERE device_id = _device_id FOR UPDATE;
  IF FOUND THEN RETURN cd; END IF;
  ct := credit_contract_of_device(_device_id);
  INSERT INTO credit_devices (store_id, device_id, op_status, contract_id, notes)
    VALUES (d.store_id, _device_id, CASE WHEN ct IS NULL THEN 'em_analise' ELSE 'vendido' END, ct, NULLIF(trim(_note), ''))
    ON CONFLICT (device_id) DO NOTHING RETURNING id INTO cd;
  IF cd IS NULL THEN SELECT id INTO cd FROM credit_devices WHERE device_id = _device_id; RETURN cd; END IF;
  INSERT INTO credit_device_events (store_id, credit_device_id, event, detail)
    VALUES (d.store_id, cd, 'cadastrado', jsonb_build_object('imei', right(coalesce(d.imei1, ''), 4), 'note', NULLIF(trim(_note), '')));
  IF ct IS NOT NULL THEN
    INSERT INTO credit_device_events (store_id, credit_device_id, event, detail) VALUES (d.store_id, cd, 'vinculado_contrato', jsonb_build_object('contract_id', ct));
  END IF;
  RETURN cd;
END $$;
REVOKE ALL ON FUNCTION public.credit_device_add(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.credit_device_add(uuid, text) TO authenticated;

/** Status operacional: em_analise ⇄ liberado, ou encerrar. "vendido" só pelo vínculo com contrato. Motivo obrigatório. */
CREATE OR REPLACE FUNCTION public.credit_device_set_status(_id uuid, _status text, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r credit_devices%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT * INTO r FROM credit_devices WHERE id = _id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aparelho do crediário não encontrado.'; END IF;
  IF NOT has_store_permission(r.store_id, 'approve_credit') THEN RAISE EXCEPTION 'Sem permissão para gerenciar aparelhos do crediário.'; END IF;
  IF _status NOT IN ('em_analise','liberado','encerrado') THEN RAISE EXCEPTION 'Status inválido.'; END IF;
  IF coalesce(trim(_reason), '') = '' THEN RAISE EXCEPTION 'Informe o motivo.'; END IF;
  IF r.op_status = 'vendido' THEN RAISE EXCEPTION 'Aparelho vendido em crediário: o status acompanha o contrato.'; END IF;
  IF r.op_status = _status THEN RETURN; END IF;
  UPDATE credit_devices SET op_status = _status, updated_at = now() WHERE id = _id;
  INSERT INTO credit_device_events (store_id, credit_device_id, event, detail)
    VALUES (r.store_id, _id, 'status', jsonb_build_object('de', r.op_status, 'para', _status, 'motivo', trim(_reason)));
END $$;
REVOKE ALL ON FUNCTION public.credit_device_set_status(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.credit_device_set_status(uuid, text, text) TO authenticated;

-- Quando um contrato de crediário é criado, vincula os iPhones da venda (reaproveita o cadastro
-- existente; cria um se o iPhone ainda não estava na lista). Nunca duplica (UNIQUE device_id).
CREATE OR REPLACE FUNCTION public.credit_devices_on_contract() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE it record; cd uuid; prev text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR it IN SELECT d.id, d.store_id, d.imei1 FROM sale_items si JOIN devices d ON d.id = si.device_id
               WHERE si.sale_id = NEW.sale_id AND d.category = 'iPhone' LOOP
      SELECT id, op_status INTO cd, prev FROM credit_devices WHERE device_id = it.id FOR UPDATE;
      IF cd IS NULL THEN
        INSERT INTO credit_devices (store_id, device_id, op_status, contract_id) VALUES (it.store_id, it.id, 'vendido', NEW.id)
          ON CONFLICT (device_id) DO UPDATE SET op_status = 'vendido', contract_id = NEW.id, updated_at = now()
          RETURNING id INTO cd;
        INSERT INTO credit_device_events (store_id, credit_device_id, event, detail)
          VALUES (it.store_id, cd, 'cadastrado', jsonb_build_object('imei', right(coalesce(it.imei1, ''), 4), 'origem', 'contrato'));
      ELSE
        UPDATE credit_devices SET op_status = 'vendido', contract_id = NEW.id, updated_at = now() WHERE id = cd;
      END IF;
      INSERT INTO credit_device_events (store_id, credit_device_id, event, detail)
        VALUES (it.store_id, cd, 'vinculado_contrato', jsonb_build_object('contract_id', NEW.id, 'status_anterior', prev));
      cd := NULL; prev := NULL;
    END LOOP;
  ELSIF TG_OP = 'UPDATE' AND NEW.status = 'cancelado' AND OLD.status <> 'cancelado' THEN
    -- Venda/contrato cancelado: o aparelho volta para análise, sem contrato (o estoque já trata o retorno).
    FOR it IN SELECT id, store_id FROM credit_devices WHERE contract_id = NEW.id LOOP
      UPDATE credit_devices SET op_status = 'em_analise', contract_id = NULL, updated_at = now() WHERE id = it.id;
      INSERT INTO credit_device_events (store_id, credit_device_id, event, detail)
        VALUES (it.store_id, it.id, 'desvinculado_contrato', jsonb_build_object('contract_id', NEW.id, 'motivo', 'contrato cancelado'));
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER credit_devices_on_contract AFTER INSERT OR UPDATE OF status ON public.credit_contracts
  FOR EACH ROW EXECUTE FUNCTION public.credit_devices_on_contract();
