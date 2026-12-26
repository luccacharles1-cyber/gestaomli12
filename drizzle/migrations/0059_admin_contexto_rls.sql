-- Complemento de 0058: a leitura direta das tabelas (RLS) segue as mesmas regras das funções admin_*.
--   * Assinaturas, solicitações e pagamentos de outra loja só com o contexto da loja aberto (loja + motivo, registrado).
--     Quem é da loja continua lendo exatamente como antes.
--   * Políticas de administrador usam is_platform_admin() (e-mail confirmado, conta não bloqueada), não só has_role().
--   * Destaques, liberações de produto e rascunhos jurídicos passam a gravar admin_audit.

ALTER POLICY "members read subscription" ON public.store_subscriptions
  USING (public.is_store_member_any(store_id) OR public.admin_store_context_ok(store_id));
ALTER POLICY "mdm subscriptions read" ON public.mdm_subscriptions
  USING (public.is_store_member(store_id) OR public.admin_store_context_ok(store_id));
ALTER POLICY "mdm requests read" ON public.mdm_requests
  USING (public.is_store_member(store_id) OR public.admin_store_context_ok(store_id));
ALTER POLICY "mdm payments read" ON public.mdm_payments
  USING (public.is_store_member(store_id) OR public.admin_store_context_ok(store_id));

ALTER POLICY "mdm events read" ON public.mdm_payment_events USING ((SELECT public.is_platform_admin()));
ALTER POLICY "admins read admin audit" ON public.admin_audit USING ((SELECT public.is_platform_admin()));
ALTER POLICY "admins insert plans" ON public.plans WITH CHECK ((SELECT public.is_platform_admin()));
ALTER POLICY "admins update plans" ON public.plans
  USING ((SELECT public.is_platform_admin())) WITH CHECK ((SELECT public.is_platform_admin()));
ALTER POLICY "admins manage highlights" ON public.highlights
  USING ((SELECT public.is_platform_admin())) WITH CHECK ((SELECT public.is_platform_admin()));
ALTER POLICY "admins manage grants" ON public.product_grants
  USING ((SELECT public.is_platform_admin())) WITH CHECK ((SELECT public.is_platform_admin()));

REVOKE TRUNCATE, TRIGGER, REFERENCES ON public.store_subscriptions, public.highlights, public.product_grants FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_row_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  INSERT INTO admin_audit (actor, action, before, after)
  VALUES (auth.uid(), TG_TABLE_NAME || '_' || lower(TG_OP),
    CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) - 'content' END,
    CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) - 'content' END);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.admin_row_audit() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER highlights_audit AFTER INSERT OR UPDATE OR DELETE ON public.highlights
  FOR EACH ROW EXECUTE FUNCTION public.admin_row_audit();
CREATE TRIGGER product_grants_audit AFTER INSERT OR UPDATE OR DELETE ON public.product_grants
  FOR EACH ROW EXECUTE FUNCTION public.admin_row_audit();
-- Só rascunhos: a publicação e a exclusão já são registradas pelas funções admin_legal_*.
CREATE TRIGGER legal_draft_audit AFTER INSERT OR UPDATE ON public.legal_document_versions
  FOR EACH ROW WHEN (NEW.status = 'rascunho') EXECUTE FUNCTION public.admin_row_audit();
