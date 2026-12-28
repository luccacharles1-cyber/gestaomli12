// Notificações de vendas: cadastro do aparelho, teste e preferências. Toda rota exige login (requireSupabaseAuth);
// as chaves do aparelho e a chave privada VAPID só passam pelo servidor.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { dbError } from "@/lib/public-error";
import { isPushEndpoint, PUSH_TITLE } from "./sale-push";

/* eslint-disable @typescript-eslint/no-explicit-any */
async function server() {
  const [{ supabaseAdmin }, s] = await Promise.all([
    import("@/integrations/supabase/client.server"),
    import("./sale-push.server"),
  ]);
  return { admin: supabaseAdmin as any, ...s };
}
const endpointSchema = z
  .string()
  .max(1000)
  .refine(isPushEndpoint, "Endereço de notificação não reconhecido.");

/** Chave pública VAPID (não é segredo) e se o servidor está configurado para enviar. */
export const pushConfig = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async () => {
    const { vapidConfig } = await server();
    const cfg = vapidConfig();
    return { configured: Boolean(cfg), publicKey: cfg?.publicKey ?? null };
  });

/** Cadastra este aparelho para o usuário logado (o mesmo aparelho passa a ser só desta conta). */
export const pushSubscribe = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      endpoint: endpointSchema,
      p256dh: z.string().regex(/^[A-Za-z0-9_-]{20,200}$/),
      auth: z.string().regex(/^[A-Za-z0-9_-]{10,100}$/),
      label: z.string().trim().max(120).default(""),
    }),
  )
  .handler(async ({ data, context }) => {
    const { admin, vapidConfig } = await server();
    if (!vapidConfig())
      throw new Error("O envio de notificações ainda não foi configurado no servidor.");
    const r = await admin.rpc("push_subscribe", {
      _user: context.userId,
      _endpoint: data.endpoint,
      _p256dh: data.p256dh,
      _auth: data.auth,
      _label: data.label || null,
    });
    if (r.error) throw dbError("push", r.error);
    return { ok: true };
  });

/**
 * Remove este aparelho. Basta ter o endereço de push do próprio aparelho (vale também para tirar um aparelho que ficou
 * com a conta anterior): só deixa de enviar, nunca revela nada.
 */
export const pushUnsubscribe = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ endpoint: endpointSchema }))
  .handler(async ({ data }) => {
    const { admin } = await server();
    const r = await admin.rpc("push_unsubscribe", { _endpoint: data.endpoint });
    if (r.error) throw dbError("push", r.error);
    return { removed: Boolean(r.data) };
  });

/** Situação deste aparelho para o usuário logado (sem chaves). */
export const pushDeviceStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ endpoint: endpointSchema }))
  .handler(async ({ data, context }) => {
    const { admin } = await server();
    const r = await admin
      .from("push_subscriptions")
      .select("user_id,disabled_at,disabled_reason,last_success_at,created_at")
      .eq("endpoint", data.endpoint)
      .maybeSingle();
    if (r.error) throw dbError("push", r.error);
    if (!r.data) return { state: "nao_cadastrado" as const };
    if (r.data.user_id !== context.userId) return { state: "outra_conta" as const };
    if (r.data.disabled_at)
      return { state: "desativado" as const, reason: String(r.data.disabled_reason ?? "") };
    return {
      state: "ativo" as const,
      since: String(r.data.created_at),
      lastAcceptedAt: (r.data.last_success_at as string | null) ?? null,
    };
  });

/** Teste só para este aparelho (até 3 a cada 10 minutos). Diz apenas se o serviço de push aceitou. */
export const pushSendTest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ endpoint: endpointSchema }))
  .handler(async ({ data, context }) => {
    const { admin, vapidConfig, webPushSender } = await server();
    const cfg = vapidConfig();
    if (!cfg) throw new Error("O envio de notificações ainda não foi configurado no servidor.");
    const start = await admin.rpc("push_test_start", {
      _user: context.userId,
      _endpoint: data.endpoint,
    });
    if (start.error) throw dbError("push", start.error);
    const sub = await admin
      .from("push_subscriptions")
      .select("endpoint,p256dh,auth")
      .eq("endpoint", data.endpoint)
      .eq("user_id", context.userId)
      .single();
    if (sub.error) throw dbError("push", sub.error);
    const { pushOutcome, pushUserTag } = await import("./sale-push");
    const res = await webPushSender(cfg)(
      sub.data,
      {
        title: PUSH_TITLE,
        body: "Teste: as notificações de vendas estão chegando neste aparelho.",
        url: "/app",
        tag: "teste",
        uid: await pushUserTag(context.userId),
      },
      300,
    );
    const outcome = pushOutcome(res.status);
    await admin.rpc("push_finish", {
      _id: start.data,
      _outcome: outcome,
      _code: res.status,
      _error: res.error,
    });
    return { outcome };
  });

/** Preferências do usuário nesta loja (lidas e gravadas com o cliente do próprio usuário: a RPC confere a loja). */
export const salePushPrefs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const r = await (context.supabase as any).rpc("sale_notification_prefs_get", {
      _store: data.storeId,
    });
    if (r.error) throw dbError("push", r.error);
    if (!r.data) throw new Error("Sem acesso a esta loja.");
    return r.data as {
      scope: "todas" | "proprias" | "nenhuma";
      hide_amount: boolean;
      can_all: boolean;
    };
  });

export const saveSalePushPrefs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      storeId: z.string().uuid(),
      scope: z.enum(["todas", "proprias", "nenhuma"]),
      hideAmount: z.boolean(),
    }),
  )
  .handler(async ({ data, context }) => {
    const r = await (context.supabase as any).rpc("sale_notification_prefs_save", {
      _store: data.storeId,
      _scope: data.scope,
      _hide_amount: data.hideAmount,
    });
    if (r.error) throw dbError("push", r.error);
    return r.data as {
      scope: "todas" | "proprias" | "nenhuma";
      hide_amount: boolean;
      can_all: boolean;
    };
  });
