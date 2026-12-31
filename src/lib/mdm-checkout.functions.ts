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

export type CheckoutStatus = "criando" | "aberto" | "pago" | "revisar" | "expirado" | "cancelado" | "estornado" | "falhou";
export type SetupStatus = "ativa" | "configurando" | "falha" | null;

/** Situação real da contratação para a tela: página de pagamento mais recente e ativação. Só leitura, sem dados pessoais. */
async function contractStatus(storeId: string): Promise<{ checkout: { status: CheckoutStatus; expiresAt: string | null } | null; setup: SetupStatus }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const db = supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  const [k, s] = await Promise.all([
    db.from("mdm_checkouts").select("status, expires_at").eq("store_id", storeId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("mdm_subscriptions").select("id, status").eq("store_id", storeId).not("status", "in", "(cancelada,recusada)").maybeSingle(),
  ]);
  if (k.error) throw dbError("mdm asaas", k.error);
  if (s.error) throw dbError("mdm asaas", s.error);
  let setup: SetupStatus = null;
  if (s.data?.status === "ativa") setup = "ativa";
  else if (s.data?.status === "aguardando_ativacao") {
    const o = await db.from("mdm_org_setup").select("state").eq("subscription_id", s.data.id).maybeSingle();
    setup = o.data?.state === "falha" ? "falha" : "configurando";
  }
  return { checkout: k.data ? { status: k.data.status as CheckoutStatus, expiresAt: k.data.expires_at as string | null } : null, setup };
}

/** "Já paguei" e a volta da página do Asaas: pergunta ao Asaas, sem depender do aviso automático, e tenta ativar se já pagou. */
export const mdmPayCheck = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(store)
  .handler(async ({ data, context }) => {
    await canManage(context.supabase, data.storeId);
    const { activateAfterPayment, currentCheckout, mdmAsaas, syncCheckout } = await import("./mdm-asaas.server");
    const a = mdmAsaas(process.env);
    const c = a && (await currentCheckout(data.storeId));
    const state = a && c ? await syncCheckout(a, c.asaas_id) : "sem_pagamento";
    if (state === "pago" && c) await activateAfterPayment(c.asaas_id);
    return { state, ...(await contractStatus(data.storeId)) };
  });

/** "Tentar de novo" a configuração do MDM depois do pagamento confirmado. Nunca cobra; no máximo uma tentativa a cada 30 s. */
export const mdmSetupRetry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(store)
  .handler(async ({ data, context }) => {
    await canManage(context.supabase, data.storeId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // A assinatura sai da loja já conferida acima, nunca de um id enviado pelo navegador.
    const s = await (supabaseAdmin as any).from("mdm_subscriptions").select("id").eq("store_id", data.storeId).eq("status", "aguardando_ativacao").maybeSingle(); // eslint-disable-line @typescript-eslint/no-explicit-any
    if (s.error) throw dbError("mdm asaas", s.error);
    if (!s.data) return { result: "nada" as const, ...(await contractStatus(data.storeId)) };
    const { provisionSubscription } = await import("./mdm-provision.server");
    const result = await provisionSubscription(s.data.id, { minGapSeconds: 30 });
    return { result, ...(await contractStatus(data.storeId)) };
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
    const db = supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const r = await db.from("mdm_checkout_config").select("*").eq("id", 1).maybeSingle();
    if (r.error) throw dbError("mdm asaas", r.error);
    const same = !!a && r.data?.key_tag === a.keyTag;
    // Última página que o Asaas recusou abrir, se nenhuma abriu depois: o motivo vem da conta da plataforma (cadastro, chave Pix…).
    const k = await db.from("mdm_checkouts").select("status, note, created_at").order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (k.error) throw dbError("mdm asaas", k.error);
    // Pacotes pagos com a configuração do MDM parada (organização na NinjaOne).
    const st = await db.from("mdm_org_setup").select("store_id, last_error, updated_at").eq("state", "falha").order("updated_at", { ascending: false }).limit(20);
    if (st.error) throw dbError("mdm asaas", st.error);
    const { ninjaConfig } = await import("./ninjaone.server");
    let ninja = false;
    try { ninja = !!ninjaConfig(process.env); } catch { /* endereço inválido conta como não configurada */ }
    return {
      lastFailure: k.data?.status === "falhou" ? { at: k.data.created_at as string, note: (k.data.note as string | null) ?? null } : null,
      setupFailures: (st.data ?? []) as Array<{ store_id: string; last_error: string | null; updated_at: string }>,
      ninjaReady: ninja,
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
