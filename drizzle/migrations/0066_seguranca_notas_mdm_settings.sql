-- Auditoria (itens 4 e 5).
-- 4. Notas fiscais (store-files/{loja}/invoices/...): ler passa a exigir `view_contracts`, a mesma permissão de
--    enviar, apagar e listar (sale_invoice_files). Os demais arquivos da loja (fotos, logo) seguem para membros.
-- 5. mdm_settings: deixava qualquer conta logada ler (cadastro é aberto, então até quem não tem loja). Agora só
--    membros com acesso a alguma loja (mesma regra da aba MDM: Vendedor não é membro) e o admin da plataforma.
--    Funções security definer (mdm_subscribe etc.) continuam lendo normalmente.

DROP POLICY IF EXISTS "store members read files" ON storage.objects;
CREATE POLICY "store members read files" ON storage.objects FOR SELECT TO authenticated USING (
  bucket_id = 'store-files'
  AND public.is_store_member(public.safe_uuid((storage.foldername(name))[1]))
  AND (
    coalesce((storage.foldername(name))[2], '') <> 'invoices'
    OR public.has_store_permission(public.safe_uuid((storage.foldername(name))[1]), 'view_contracts')
  )
);

DROP POLICY IF EXISTS "mdm settings read" ON public.mdm_settings;
CREATE POLICY "mdm settings read" ON public.mdm_settings FOR SELECT TO authenticated USING (
  public.is_platform_admin()
  OR EXISTS (
    SELECT 1 FROM public.store_members m
    WHERE m.user_id = (SELECT auth.uid()) AND public.is_store_member(m.store_id)
  )
);
