-- MDM: pacotes de certificados com pagamento único (12 ou 24 meses), no lugar das mensalidades.
-- Um pacote é um mdm_plans com term_months: ali e na assinatura, monthly_price guarda o TOTAL do período, não um valor por mês.
-- Quantidade avulsa usa o preço unitário do maior pacote que cabe nela. O total é sempre calculado aqui, nunca no navegador.
-- Os pacotes entram INATIVOS: ligar só depois de publicar a tela nova (mdm_packages_enable), senão a antiga os mostraria como "/mês".

ALTER TABLE public.mdm_plans ADD COLUMN term_months int CHECK (term_months BETWEEN 1 AND 60);
ALTER TABLE public.mdm_subscriptions
  ADD COLUMN term_months int CHECK (term_months BETWEEN 1 AND 60),
  ADD COLUMN pay_method text CHECK (pay_method IN ('pix', 'cartao')),
  ADD CONSTRAINT mdm_subscriptions_package_check CHECK ((term_months IS NULL) = (pay_method IS NULL));
ALTER TABLE public.mdm_settings
  ADD COLUMN card_fee_pct numeric(5,2) NOT NULL DEFAULT 4.30 CHECK (card_fee_pct BETWEEN 0 AND 50),
  ADD COLUMN card_max_installments int NOT NULL DEFAULT 12 CHECK (card_max_installments BETWEEN 1 AND 24);

INSERT INTO public.mdm_plans (name, device_limit, monthly_price, term_months, recommended, active, sort)
SELECT CASE WHEN q = 1 THEN '1 certificado' ELSE q || ' certificados' END || ' · ' || t.term || ' meses', q,
  q * CASE WHEN q >= 10 THEN t.pack ELSE t.single END, t.term, q = 20, false, t.term * 1000 + q
FROM (VALUES (12, 150.00, 120.00), (24, 249.99, 219.99)) t(term, single, pack), unnest(ARRAY[1, 10, 20, 30, 50]) q;

CREATE FUNCTION public.mdm_package_price(_term int, _qty int, _method text, OUT plan_id uuid, OUT total numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT p.id, round(round(p.monthly_price / p.device_limit, 2) * _qty
      * CASE WHEN _method = 'cartao' THEN 1 + (SELECT card_fee_pct FROM mdm_settings WHERE id = 1) / 100 ELSE 1 END, 2)
  FROM mdm_plans p
  WHERE p.active AND NOT p.is_custom AND p.term_months = _term AND p.device_limit <= _qty
    AND _qty BETWEEN 1 AND 1000 AND _method IN ('pix', 'cartao')
  ORDER BY p.device_limit DESC LIMIT 1 $$;

-- Escolha do pacote: cria ou troca a contratação "iniciada" (sem termos, sem pagamento, não ativa), como mdm_start.
CREATE FUNCTION public.mdm_start_package(_store_id uuid, _term int, _qty int, _method text, _client_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE q record; sub mdm_subscriptions; _name text; _new boolean := false;
BEGIN
  IF NOT public.mdm_can_manage(_store_id) THEN
    RAISE EXCEPTION 'Só o proprietário ou quem gerencia a equipe pode contratar o MDM.'; END IF;
  IF coalesce(length(_client_token), 0) NOT BETWEEN 16 AND 100 THEN RAISE EXCEPTION 'Identificador inválido.'; END IF;
  SELECT * INTO q FROM public.mdm_package_price(_term, _qty, _method);
  IF q.total IS NULL THEN RAISE EXCEPTION 'Pacote indisponível.'; END IF;
  _name := CASE WHEN _qty = 1 THEN '1 certificado' ELSE _qty || ' certificados' END || ' · ' || _term || ' meses';
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  sub := public.mdm_open_subscription(_store_id);
  IF sub.id IS NOT NULL AND sub.status <> 'iniciada' THEN RAISE EXCEPTION 'Esta loja já tem uma contratação de MDM em andamento.'; END IF;
  IF sub.id IS NOT NULL THEN
    UPDATE mdm_subscriptions SET plan_id = q.plan_id, plan_name = _name, device_limit = _qty, monthly_price = q.total,
      term_months = _term, pay_method = _method, updated_at = now() WHERE id = sub.id RETURNING * INTO sub;
  ELSE
    INSERT INTO mdm_subscriptions (store_id, plan_id, plan_name, device_limit, monthly_price, term_months, pay_method, status,
      payment_mode, payment_status, requested_by, client_token)
    VALUES (_store_id, q.plan_id, _name, _qty, q.total, _term, _method, 'iniciada', 'manual', 'a_combinar', auth.uid(), _client_token)
    RETURNING * INTO sub;
    _new := true;
  END IF;
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (_store_id, auth.uid(), CASE WHEN _new THEN 'mdm_contratacao_iniciada' ELSE 'mdm_plano_escolhido' END, NULL, NULL,
    jsonb_build_object('subscription', sub.id, 'plano', _name, 'limite', _qty, 'valor', q.total, 'meses', _term, 'forma', _method));
  RETURN jsonb_build_object('id', sub.id, 'status', sub.status, 'replayed', NOT _new);
END $$;

-- Ajustes pontuais nas funções existentes. Cada troca é conferida: se o trecho não existir, a migração para.
DO $do$
DECLARE d text; n text;
BEGIN
  -- mdm_start só atende planos mensais e limpa os dados de pacote ao trocar.
  d := pg_get_functiondef('public.mdm_start(uuid,uuid,text)'::regprocedure);
  n := replace(d, 'NOT p.active OR p.is_custom OR', 'NOT p.active OR p.is_custom OR p.term_months IS NOT NULL OR');
  IF n = d THEN RAISE EXCEPTION 'mdm_start mudou: revise a 0063.'; END IF;
  d := n;
  n := replace(d, 'monthly_price = p.monthly_price, updated_at', 'monthly_price = p.monthly_price, term_months = NULL, pay_method = NULL, updated_at');
  IF n = d THEN RAISE EXCEPTION 'mdm_start mudou: revise a 0063.'; END IF;
  EXECUTE n;

  -- mdm_request_change compara mensalidades: pacote ativo pede mais certificados pela proposta.
  d := pg_get_functiondef('public.mdm_request_change(uuid,uuid,text)'::regprocedure);
  n := replace(d, 'NOT p.active OR p.is_custom THEN', 'NOT p.active OR p.is_custom OR p.term_months IS NOT NULL OR sub.term_months IS NOT NULL THEN');
  IF n = d THEN RAISE EXCEPTION 'mdm_request_change mudou: revise a 0063.'; END IF;
  EXECUTE n;

  -- mdm_subscribe conclui o pacote escolhido (quantidade e total da contratação iniciada), conferindo o preço de hoje.
  d := pg_get_functiondef('public.mdm_subscribe(uuid,uuid,text,jsonb,text,text)'::regprocedure);
  n := replace(d, $x$RAISE EXCEPTION 'Plano personalizado: solicite uma proposta.'; END IF;$x$, $x$RAISE EXCEPTION 'Plano personalizado: solicite uma proposta.'; END IF;
  IF open.term_months IS NOT NULL THEN
    IF p.id IS DISTINCT FROM open.plan_id
       OR (SELECT q.total FROM public.mdm_package_price(open.term_months, open.device_limit, open.pay_method) q) IS DISTINCT FROM open.monthly_price THEN
      RAISE EXCEPTION 'O preço do pacote mudou. Escolha de novo em "Ver planos".'; END IF;
    p.name := open.plan_name; p.device_limit := open.device_limit; p.monthly_price := open.monthly_price;
  ELSIF p.term_months IS NOT NULL THEN
    RAISE EXCEPTION 'Escolha o pacote em "Ver planos".';
  END IF;$x$);
  IF n = d THEN RAISE EXCEPTION 'mdm_subscribe mudou: revise a 0063.'; END IF;
  EXECUTE n;
END $do$;

-- Validade do pacote: conta da ativação. Vencer não bloqueia aparelho nem encerra nada sozinho.
CREATE FUNCTION public.mdm_package_validity() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF NEW.term_months IS NOT NULL AND NEW.status = 'ativa' AND OLD.activated_at IS NULL AND NEW.activated_at IS NOT NULL THEN
    NEW.next_charge_date := ((NEW.activated_at AT TIME ZONE 'America/Sao_Paulo')::date + make_interval(months => NEW.term_months))::date;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mdm_package_validity BEFORE UPDATE ON public.mdm_subscriptions FOR EACH ROW EXECUTE FUNCTION public.mdm_package_validity();

-- Troca o que o lojista vê: true = pacotes, false = volta às mensalidades. Contratações existentes não mudam.
CREATE FUNCTION public.mdm_packages_enable(_on boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin();
  IF _on IS NULL THEN RAISE EXCEPTION 'Informe ligar ou desligar.'; END IF;
  UPDATE mdm_plans SET active = CASE WHEN term_months IS NOT NULL THEN _on ELSE NOT _on END, updated_at = now() WHERE NOT is_custom;
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (NULL, auth.uid(), 'mdm_pacotes', NULL, NULL, jsonb_build_object('ligados', _on));
END $$;

REVOKE ALL ON FUNCTION public.mdm_package_price(int, int, text), public.mdm_start_package(uuid, int, int, text, text),
  public.mdm_package_validity(), public.mdm_packages_enable(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdm_start_package(uuid, int, int, text, text), public.mdm_packages_enable(boolean) TO authenticated;
