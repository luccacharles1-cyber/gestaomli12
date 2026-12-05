-- Troca de perfil Gerente <-> Vendedor pela Equipe (proprietário). set_member_role já aceitava qualquer
-- papel; só o registro em admin_audit chamava toda troca de 'owner_granted'/'owner_revoked'. Agora a
-- ação diz o que aconteceu (role_changed quando nenhum lado é proprietário). Regras inalteradas: só
-- proprietário, trava a loja, nunca deixa a loja sem proprietário.
CREATE OR REPLACE FUNCTION public.set_member_role(_member_id uuid, _role store_role, _reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE m store_members; _owners integer; _o boolean := _role = 'owner'; _was text;
BEGIN
  SELECT * INTO m FROM store_members WHERE id = _member_id;
  IF NOT FOUND OR NOT public.is_store_owner(m.store_id) THEN RAISE EXCEPTION 'Somente proprietário altera o perfil de proprietário.'; END IF;
  IF m.role = _role THEN RETURN; END IF;
  PERFORM 1 FROM stores WHERE id = m.store_id FOR UPDATE; -- serialize owner changes per store
  SELECT * INTO m FROM store_members WHERE id = _member_id;
  _was := m.role::text;
  IF m.role = 'owner' THEN
    SELECT count(*) INTO _owners FROM store_members WHERE store_id = m.store_id AND role = 'owner';
    IF _owners <= 1 THEN RAISE EXCEPTION 'A loja precisa manter pelo menos um proprietário.'; END IF;
  END IF;
  UPDATE store_members SET role = _role,
    can_view_costs = can_view_costs OR _o, can_view_finance = can_view_finance OR _o, can_give_discounts = can_give_discounts OR _o,
    can_approve_evaluations = can_approve_evaluations OR _o, can_manage_inventory = can_manage_inventory OR _o, can_manage_team = can_manage_team OR _o,
    can_register_sales = can_register_sales OR _o, can_cancel_sales = can_cancel_sales OR _o, can_register_payments = can_register_payments OR _o,
    can_reverse_payments = can_reverse_payments OR _o, can_approve_credit = can_approve_credit OR _o, can_renegotiate = can_renegotiate OR _o,
    can_view_contracts = can_view_contracts OR _o
  WHERE id = _member_id;
  INSERT INTO admin_audit(store_id, actor, action, reason, before, after)
  VALUES (m.store_id, auth.uid(),
    CASE WHEN _o THEN 'owner_granted' WHEN _was = 'owner' THEN 'owner_revoked' ELSE 'role_changed' END,
    nullif(trim(_reason),''),
    jsonb_build_object('email', m.email, 'role', _was), jsonb_build_object('email', m.email, 'role', _role));
END $$;
