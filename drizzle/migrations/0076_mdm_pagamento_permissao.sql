-- O servidor confere quem pode contratar e pagar o MDM com a sessão do próprio usuário (mdmSubscribe, mdmPay, mdmPayCheck e
-- mdmPayReset), mas a 0053 só liberou mdm_can_manage para service_role: a chamada voltava 403 e ninguém conseguia pagar.
-- A função só responde sobre quem está logado (auth.uid + manage_team), como has_store_permission, que já é liberada.
GRANT EXECUTE ON FUNCTION public.mdm_can_manage(uuid) TO authenticated;
