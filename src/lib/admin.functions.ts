import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { serverEnvStatus } from "./admin-env";

/**
 * Administração da plataforma: quais integrações têm credenciais configuradas no servidor.
 * Devolve só "configurada sim/não" — nunca o valor de uma chave. O papel é conferido no banco
 * (is_platform_admin, com o cliente do próprio usuário), nunca por e-mail ou dado do navegador.
 */
export const adminServerStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const ok = await context.supabase.rpc("is_platform_admin");
    if (ok.error || ok.data !== true) throw new Error("Acesso restrito ao administrador da plataforma.");
    return serverEnvStatus(process.env);
  });
