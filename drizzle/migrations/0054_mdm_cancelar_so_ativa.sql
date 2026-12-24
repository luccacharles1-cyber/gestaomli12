-- MDM: o pedido de cancelamento só existe para assinatura ATIVA. Antes, uma contratação ainda não ativada
-- podia ir para "cancelamento_solicitado" e, se a equipe recusasse o pedido, voltaria como "ativa" sem
-- nunca ter sido ativada. Contratações pendentes são encerradas pela equipe ("recusar"), via suporte.
CREATE OR REPLACE FUNCTION public.mdm_request_cancel(_store_id uuid, _message text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE sub mdm_subscriptions; s mdm_settings; _end date; _id uuid;
BEGIN
  IF NOT public.mdm_can_manage(_store_id) THEN
    RAISE EXCEPTION 'Só o proprietário ou quem gerencia a equipe pode cancelar o MDM.'; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  sub := public.mdm_open_subscription(_store_id);
  IF sub.id IS NULL THEN RAISE EXCEPTION 'Não há assinatura de MDM para cancelar.'; END IF;
  IF sub.status = 'cancelamento_solicitado' THEN RAISE EXCEPTION 'O cancelamento já foi solicitado.'; END IF;
  IF sub.status <> 'ativa' THEN
    RAISE EXCEPTION 'A contratação ainda não foi ativada. Para desistir, fale com o suporte.'; END IF;
  SELECT * INTO s FROM mdm_settings WHERE id = 1;
  _end := coalesce(sub.next_charge_date, (now() AT TIME ZONE 'America/Sao_Paulo')::date + s.cancel_notice_days);
  BEGIN
    INSERT INTO mdm_requests (store_id, subscription_id, kind, from_limit, from_price, message, effective_note, created_by)
    VALUES (_store_id, sub.id, 'cancelamento', sub.device_limit, sub.monthly_price,
      nullif(left(btrim(coalesce(_message, '')), 2000), ''), 'Encerramento previsto em ' || to_char(_end, 'DD/MM/YYYY'), auth.uid())
    RETURNING id INTO _id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Já existe uma solicitação de mudança ou cancelamento em aberto.';
  END;
  UPDATE mdm_subscriptions SET status = 'cancelamento_solicitado', cancel_requested_at = now(),
    cancel_effective_date = _end, updated_at = now() WHERE id = sub.id;
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (_store_id, auth.uid(), 'mdm_cancelamento_solicitado', nullif(btrim(coalesce(_message, '')), ''),
    jsonb_build_object('status', sub.status), jsonb_build_object('status', 'cancelamento_solicitado', 'encerramento', _end));
  RETURN jsonb_build_object('request', _id, 'effective_date', _end);
END $$;
REVOKE ALL ON FUNCTION public.mdm_request_cancel(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mdm_request_cancel(uuid, text) TO authenticated;
