import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { dbError } from "@/lib/public-error";

/** Pagamento dos pacotes do MDM na página do Asaas. Pagar ou trocar: quem pode contratar (mdm_can_manage). Conta do Asaas: administrador. */
type Rpc = { rpc: (fn: string, a?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> };
async function canManage(db: unknown, storeId: string) {
  const r = await (db as Rpc).rpc("mdm_can_manage", { _store_id: storeId });
  if (r.error || r.data !== true) throw new Error("Só o proprietário ou quem gerencia a equipe pode pagar ou trocar o pacote.");
}
async function platformAdmin(db: unknown) {
  const r = await (db as Rpc).rpc("is_platform_admin");
  if (r.error || r.data !== true) throw new Error("Acesso restrito ao administrador da plataforma.");
}
const store = z.object({ storeId: z.string().uuid() });

export const mdmPay = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(store)
  .handler(async ({ data, context }) => {
    await canManage(context.supabase, data.storeId);
    const { currentCheckout, onlinePayment, openCheckout, syncCheckout } = await import("./mdm-asaas.server");
    const a = await onlinePayment(data.storeId);
    if (!a) throw new Error("O pagamento online está desligado agora. A equipe entra em contato para combinar o pagamento.");
    // Já pagou e o aviso não chegou? Confere antes de abrir outra página.
    const c = await currentCheckout(data.storeId);
    if (c && (await syncCheckout(a, c.asaas_id)) === "pago") return { url: null as string | null };
    return { url: (await openCheckout(a, data.storeId, context.userId)) as string | null };
  });

/** "Já paguei": pergunta ao Asaas, sem depender do aviso automático. */
export const mdmPayCheck = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(store)
  .handler(async ({ data, context }) => {
    await canManage(context.supabase, data.storeId);
    const { currentCheckout, mdmAsaas, syncCheckout } = await import("./mdm-asaas.server");
    const a = mdmAsaas(process.env);
    const c = a && (await currentCheckout(data.storeId));
    return { state: a && c ? await syncCheckout(a, c.asaas_id) : "sem_pagamento" };
  });

/** Troca de pacote ou de forma de pagamento: cancela a página no Asaas e volta a contratação para a escolha. */
export const mdmPayReset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(store)
  .handler(async ({ data, context }) => {
    await canManage(context.supabase, data.storeId);
    const { currentCheckout, mdmAsaas, syncCheckout } = await import("./mdm-asaas.server");
    const c = await currentCheckout(data.storeId);
    if (c) {
      const a = mdmAsaas(process.env);
      if (!a) throw new Error("O pagamento online está desligado agora. Fale com a equipe para trocar o pacote.");
      const { AsaasError } = await import("./asaas.server");
      let state = await syncCheckout(a, c.asaas_id);
      if (state === "aberto") {
        // Página já vencida ou cancelada no Asaas responde com recusa: a conferência seguinte decide.
        try { await a.call("POST", `/checkouts/${encodeURIComponent(c.asaas_id)}/cancel`); } catch (e) { if (!(e instanceof AsaasError) || e.uncertain || e.status === 401 || e.status === 403) throw e; }
        state = await syncCheckout(a, c.asaas_id, "cancelado");
      }
      if (state === "pago") throw new Error("O pagamento já foi confirmado. Atualize a página.");
      if (state === "revisar") throw new Error("Há um pagamento em conferência pela equipe. Aguarde antes de trocar o pacote.");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const r = await (supabaseAdmin as unknown as Rpc).rpc("mdm_checkout_reset", { _store_id: data.storeId, _actor: context.userId });
    if (r.error) throw dbError("mdm asaas", r.error);
    return { ok: true };
  });

export const mdmAsaasStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await platformAdmin(context.supabase);
    const { mdmAsaas } = await import("./mdm-asaas.server");
    let a = null, problem: string | null = null;
    try { a = mdmAsaas(process.env); } catch (e) { problem = (e as Error).message; }
    if (!problem && !a) problem = "Falta a variável MDM_ASAAS_API_KEY no servidor.";
    else if (a && !a.base.startsWith("https://")) problem = "Falta o endereço público do sistema com https (VITE_PUBLIC_APP_URL): sem ele o Asaas não consegue avisar os pagamentos.";
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const r = await (supabaseAdmin as any).from("mdm_checkout_config").select("*").eq("id", 1).maybeSingle(); // eslint-disable-line @typescript-eslint/no-explicit-any
    if (r.error) throw dbError("mdm asaas", r.error);
    const same = !!a && r.data?.key_tag === a.keyTag;
    return {
      problem, environment: a?.environment ?? null, active: same && !!r.data.active, keyChanged: !!a && !!r.data && !same,
      holder: same ? (r.data.holder as string | null) : null, testedAt: same ? (r.data.tested_at as string) : null,
      sandboxStore: !!process.env["MDM_ASAAS_SANDBOX_STORE_ID"]?.trim(),
    };
  });

/** Liga: confere a chave, cadastra o aviso de pagamento no Asaas e só então abre o pagamento online. Desligar não afeta páginas já abertas. */
export const mdmAsaasSetup = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ active: z.boolean(), email: z.string().trim().email().max(160).optional() }))
  .handler(async ({ data, context }) => {
    await platformAdmin(context.supabase);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    let row: Record<string, unknown>;
    if (data.active) {
      const { MDM_ASAAS_EVENTS, mdmAsaas } = await import("./mdm-asaas.server");
      const { ensureWebhook } = await import("./asaas.server");
      const a = mdmAsaas(process.env);
      if (!a) throw new Error("Falta a variável MDM_ASAAS_API_KEY no servidor.");
      if (!a.base.startsWith("https://")) throw new Error("Configure o endereço público do sistema (VITE_PUBLIC_APP_URL, com https).");
      if (!data.email) throw new Error("Informe o e-mail que recebe os alertas do Asaas.");
      const info = await a.call<{ name?: string; companyName?: string }>("GET", "/myAccount/commercialInfo/");
      await ensureWebhook(a.call, `${a.base}/api/public/mdm/asaas-webhook`, data.email, a.webhookToken, MDM_ASAAS_EVENTS);
      row = { key_tag: a.keyTag, environment: a.environment, holder: info.companyName || info.name || null, active: true, tested_at: new Date().toISOString() };
      const r = await db.from("mdm_checkout_config").upsert({ id: 1, ...row, updated_by: context.userId });
      if (r.error) throw dbError("mdm asaas", r.error);
    } else {
      row = { active: false };
      const r = await db.from("mdm_checkout_config").update({ active: false, updated_by: context.userId }).eq("id", 1);
      if (r.error) throw dbError("mdm asaas", r.error);
    }
    const log = await db.from("admin_audit").insert({ store_id: null, actor: context.userId, action: data.active ? "mdm_asaas_ligado" : "mdm_asaas_desligado", after: { ambiente: row["environment"] ?? null, conta: row["holder"] ?? null } });
    if (log.error) throw dbError("mdm asaas", log.error);
    return { ok: true };
  });
