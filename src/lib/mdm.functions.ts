import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { dbError } from "@/lib/public-error";

/**
 * MDM — funções de servidor. A contratação passa por aqui para que a forma de pagamento (provedor ou
 * atendimento manual) seja decidida no servidor, não no navegador. As regras e permissões continuam no
 * banco (mdm_subscribe etc., com a sessão de quem está logado).
 */
type Rpc = {
  rpc: (
    fn: string,
    a: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

/** O que está integrado no servidor (sem revelar chaves). */
export const mdmServerStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => {
    const { paymentConfig, mdmVendor } = await import("./mdm-provider.server");
    const p = paymentConfig(process.env);
    return {
      checkout: p.checkoutReady,
      paymentWebhook: p.webhookReady,
      vendor: mdmVendor(process.env)?.name ?? null,
    };
  });

export const mdmSubscribe = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      storeId: z.string().uuid(),
      planId: z.string().uuid(),
      termsVersion: z.string().min(1).max(100),
      clientToken: z.string().min(16).max(100),
      contact: z.object({
        responsavel: z.string().max(120).optional(),
        razao_social: z.string().max(160).optional(),
        documento: z.string().max(30).optional(),
        email: z.string().max(160).optional(),
        telefone: z.string().max(40).optional(),
      }),
    }),
  )
  .handler(async ({ data, context }) => {
    const { paymentConfig } = await import("./mdm-provider.server");
    const mode = paymentConfig(process.env).checkoutReady ? "provedor" : "manual";
    const db = context.supabase as unknown as Rpc;
    const r = await db.rpc("mdm_subscribe", {
      _store_id: data.storeId,
      _plan_id: data.planId,
      _terms_version: data.termsVersion,
      _contact: data.contact,
      _client_token: data.clientToken,
      _payment_mode: mode,
    });
    if (r.error) throw dbError("mdm", r.error);
    // Com um provedor integrado, aqui se criaria o checkout com a referência externa = id da assinatura.
    // O retorno do checkout nunca confirma pagamento: só o webhook validado faz isso.
    return {
      ...(r.data as { id: string; status: string; replayed: boolean }),
      checkoutUrl: null as string | null,
      mode,
    };
  });

/** Administrador: lê no fornecedor quantos aparelhos a loja tem vinculados. */
export const mdmSyncDevices = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ subscriptionId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    // Papel conferido no banco (e-mail confirmado, conta ativa), com o cliente do próprio usuário.
    const isAdmin = await context.supabase.rpc("is_platform_admin");
    if (isAdmin.error || isAdmin.data !== true) throw new Error("Acesso restrito ao administrador da plataforma.");
    const { mdmVendor } = await import("./mdm-provider.server");
    const vendor = mdmVendor(process.env);
    if (!vendor)
      throw new Error(
        "Nenhum fornecedor de MDM integrado ainda. Informe a quantidade manualmente.",
      );
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const sub = await admin
      .from("mdm_subscriptions")
      .select("id, store_id, provider_org_id")
      .eq("id", data.subscriptionId)
      .maybeSingle();
    if (!sub.data) throw new Error("Contratação não encontrada.");
    // Mexe nos dados de uma loja: exige o contexto explícito (loja + motivo) aberto por este administrador.
    const ctxOk = await context.supabase.rpc("admin_store_context_ok", { _store_id: sub.data.store_id });
    if (ctxOk.error || ctxOk.data !== true)
      throw new Error("Selecione a loja e informe o motivo do acesso antes de administrar os dados dela.");
    if (!sub.data.provider_org_id)
      throw new Error("Vincule a loja à organização no fornecedor antes de sincronizar.");
    const n = await vendor.countDevices(sub.data.provider_org_id);
    const r = await admin.rpc("mdm_provider_set_devices", {
      _subscription_id: sub.data.id,
      _devices: n,
    });
    if (r.error) throw dbError("mdm", r.error);
    await admin
      .from("admin_audit")
      .insert({
        store_id: sub.data.store_id,
        actor: context.userId,
        action: "mdm_sincronizar_aparelhos",
        reason: vendor.name,
        after: { devices_enrolled: n },
      });
    return { devices: n };
  });
