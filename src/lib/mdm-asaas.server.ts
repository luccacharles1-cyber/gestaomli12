// Pagamento dos pacotes do MDM pelo Asaas Checkout (SOMENTE SERVIDOR), na conta da plataforma: MDM_ASAAS_API_KEY.
// Não confundir com asaas.functions.ts, que cobra as parcelas dos clientes na conta de cada loja.
import { createHash, createHmac } from "node:crypto";
import { AsaasError, asaasClient, type AsaasEnv, type Call } from "./asaas.server";
import { packageInstallments, type PayMethod } from "./mdm-packages";
import { toCents } from "./money";

export const MDM_ASAAS_EVENTS = ["CHECKOUT_PAID", "CHECKOUT_CANCELED", "CHECKOUT_EXPIRED", "PAYMENT_CONFIRMED", "PAYMENT_RECEIVED", "PAYMENT_REFUNDED", "PAYMENT_PARTIALLY_REFUNDED", "PAYMENT_CHARGEBACK_REQUESTED"];
const EXPIRE_MINUTES = 1440;

export type MdmAsaas = { environment: AsaasEnv; keyTag: string; webhookToken: string; base: string; call: Call };
/** Conta da plataforma, lida do ambiente. O ambiente do Asaas sai do prefixo da própria chave. null = sem chave. */
export function mdmAsaas(env: Record<string, string | undefined>, f?: typeof fetch): MdmAsaas | null {
  const key = env["MDM_ASAAS_API_KEY"]?.trim().replace(/^\\/, "");
  if (!key) return null;
  const environment: AsaasEnv | null = key.startsWith("$aact_prod_") ? "producao" : key.startsWith("$aact_hmlg_") ? "sandbox" : null;
  if (!environment) throw new Error("MDM_ASAAS_API_KEY não parece uma chave do Asaas (começa com $aact_prod_ ou $aact_hmlg_).");
  return {
    environment,
    keyTag: createHash("sha256").update(key).digest("hex").slice(0, 16),
    // Derivado da chave: não precisa de outra variável e muda junto com ela.
    webhookToken: createHmac("sha256", key).update("mdm-asaas-webhook").digest("hex"),
    base: (env["VITE_PUBLIC_APP_URL"] ?? "").trim().replace(/\/+$/, ""),
    call: asaasClient(environment, key, f),
  };
}

type Db = any; // eslint-disable-line @typescript-eslint/no-explicit-any
async function admin(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}
/** Pagamento online ligado para esta loja: chave conferida em /admin e, no sandbox, só a loja de teste. */
export async function onlinePayment(storeId: string | null): Promise<MdmAsaas | null> {
  try {
    const a = mdmAsaas(process.env);
    if (!a || !a.base.startsWith("https://")) return null;
    if (a.environment === "sandbox" && (!storeId || storeId !== process.env["MDM_ASAAS_SANDBOX_STORE_ID"]?.trim())) return null;
    const r = await (await admin()).from("mdm_checkout_config").select("key_tag, active").eq("id", 1).maybeSingle();
    if (r.error) throw new Error(r.error.message);
    return r.data?.active && r.data.key_tag === a.keyTag ? a : null;
  } catch (e) {
    console.error("mdm asaas", (e as Error).message);
    return null; // na dúvida, segue o atendimento manual
  }
}

export type CheckoutOrder = { method: PayMethod; amount: number | string; quantity: number; name: string; term: number };
/** Corpo do Asaas Checkout: valor fechado do pacote; no cartão, a loja escolhe as parcelas até o limite do pacote. */
export function checkoutBody(o: CheckoutOrder, reference: string, base: string, maxInstallments: number) {
  const back = `${base}/app/mdm/dashboard?secao=mensalidade`;
  const n = o.method === "cartao" ? packageInstallments(o.quantity, maxInstallments) : 1;
  return {
    billingTypes: [o.method === "cartao" ? "CREDIT_CARD" : "PIX"],
    chargeTypes: n > 1 ? ["DETACHED", "INSTALLMENT"] : ["DETACHED"],
    minutesToExpire: EXPIRE_MINUTES,
    externalReference: reference,
    callback: { successUrl: back, cancelUrl: back, expiredUrl: back },
    items: [{ name: o.name.slice(0, 30), description: `MDM Gestão MLI: ${o.quantity} iPhone(s) por ${o.term} meses`.slice(0, 150), quantity: 1, value: Number(o.amount) }],
    ...(n > 1 ? { installment: { maxInstallmentCount: n } } : {}),
  };
}
/** Só aceita endereço do próprio Asaas; sem link na resposta, monta o oficial pelo id. */
export function checkoutUrl(environment: AsaasEnv, id: string, link: unknown): string {
  if (typeof link === "string") {
    try {
      const u = new URL(link);
      if (u.protocol === "https:" && (u.hostname === "asaas.com" || u.hostname.endsWith(".asaas.com"))) return u.toString();
    } catch { /* usa o endereço oficial */ }
  }
  return `https://${environment === "sandbox" ? "sandbox.asaas.com" : "asaas.com"}/checkoutSession/show?id=${encodeURIComponent(id)}`;
}

/** Abre (ou reaproveita) a página de pagamento da contratação que aguarda pagamento. Quem chama já conferiu a permissão. */
export async function openCheckout(a: MdmAsaas, storeId: string, userId: string): Promise<string> {
  const { dbError } = await import("./public-error");
  const db = await admin();
  const b = await db.rpc("mdm_checkout_begin", { _store_id: storeId, _environment: a.environment, _actor: userId });
  if (b.error) throw dbError("mdm asaas", b.error);
  const o = b.data as { id: string; url: string | null } & CheckoutOrder;
  if (o.url) return o.url;
  try {
    const s = await db.from("mdm_settings").select("card_max_installments").eq("id", 1).maybeSingle();
    if (s.error) throw dbError("mdm asaas", s.error);
    const expires = new Date(Date.now() + EXPIRE_MINUTES * 60_000).toISOString();
    const r = await a.call<{ id?: string; link?: string }>("POST", "/checkouts", checkoutBody(o, o.id, a.base, s.data?.card_max_installments ?? 1));
    if (!r.id) throw new AsaasError("O Asaas não devolveu a página de pagamento. Tente de novo.", true);
    const url = checkoutUrl(a.environment, r.id, r.link);
    const saved = await db.rpc("mdm_checkout_opened", { _id: o.id, _asaas_id: r.id, _url: url, _expires_at: expires });
    if (saved.error) throw dbError("mdm asaas", saved.error);
    return url;
  } catch (e) {
    // O link não chegou a ninguém: mesmo que a página exista no Asaas, não há como pagá-la. Libera para tentar de novo.
    await db.rpc("mdm_checkout_failed", { _id: o.id, _note: (e as Error).message });
    throw e;
  }
}

export type CheckoutState = "pendente" | "pago" | "estornado" | "revisar";
type Pay = { id?: unknown; status?: unknown; value?: unknown; deleted?: unknown; checkoutSession?: unknown };
/** Situação real, pelas cobranças desta página lidas na API. No parcelado, o pago é a soma de todas as parcelas. */
export function checkoutState(checkoutId: string, payments: Pay[], amount: number | string): { state: CheckoutState; paid: number } {
  // Confere o vínculo em cada cobrança: se a API ignorasse o filtro, cobranças de outros clientes não entrariam na conta.
  const mine = payments.filter((p) => p.checkoutSession === checkoutId && p.deleted !== true);
  const has = (...s: string[]) => mine.some((p) => s.includes(String(p.status)));
  const paidCents = mine.filter((p) => p.status === "CONFIRMED" || p.status === "RECEIVED").reduce((t, p) => t + toCents(Number(p.value)), 0);
  const paid = paidCents / 100;
  if (has("CHARGEBACK_REQUESTED", "CHARGEBACK_DISPUTE", "AWAITING_CHARGEBACK_REVERSAL")) return { state: "revisar", paid };
  if (mine.length > 0 && mine.every((p) => p.status === "REFUNDED")) return { state: "estornado", paid };
  if (has("REFUNDED", "REFUND_REQUESTED", "REFUND_IN_PROGRESS")) return { state: "revisar", paid };
  if (paidCents === 0) return { state: "pendente", paid };
  if (paidCents === toCents(Number(amount))) return { state: "pago", paid };
  // Parcelas ainda sendo confirmadas: espera. Tudo confirmado com outro total: a equipe confere.
  return { state: paidCents < toCents(Number(amount)) && has("PENDING", "AWAITING_RISK_ANALYSIS") ? "pendente" : "revisar", paid };
}

export type Hint = "expirado" | "cancelado" | "revisar" | null;
/** Lê o Asaas e aplica no banco. `hint` vem do aviso e só vale se as cobranças não disserem outra coisa. */
export async function syncCheckout(a: MdmAsaas, checkoutId: string, hint: Hint = null): Promise<string> {
  const db = await admin();
  const c = await db.from("mdm_checkouts").select("amount, environment").eq("asaas_id", checkoutId).maybeSingle();
  if (c.error) throw new Error(c.error.message);
  if (!c.data || c.data.environment !== a.environment) return "ignorado";
  const list = await a.call<{ data?: Pay[] }>("GET", `/payments?checkoutSession=${encodeURIComponent(checkoutId)}&limit=100`);
  const s = checkoutState(checkoutId, list.data ?? [], c.data.amount);
  const state = hint === "revisar" && s.state === "pago" ? "revisar" : s.state === "pendente" && (hint === "expirado" || hint === "cancelado") ? hint : s.state;
  const r = await db.rpc("mdm_checkout_apply", { _asaas_id: checkoutId, _state: state, _paid: s.paid });
  if (r.error) throw new Error(r.error.message);
  return r.data as string;
}

/** Aviso do Asaas → página de pagamento a conferir. null = aviso de outra coisa (a conta pode ter outras cobranças). */
export function parseCheckoutEvent(body: unknown): { checkoutId: string; hint: Hint } | null {
  const e = body as { event?: unknown; checkout?: { id?: unknown }; payment?: { checkoutSession?: unknown } } | null;
  if (!e || typeof e.event !== "string" || !MDM_ASAAS_EVENTS.includes(e.event)) return null;
  const id = e.event.startsWith("CHECKOUT_") ? e.checkout?.id : e.payment?.checkoutSession;
  if (typeof id !== "string" || !/^[\w-]{1,100}$/.test(id)) return null;
  const hint: Hint = e.event === "CHECKOUT_EXPIRED" ? "expirado" : e.event === "CHECKOUT_CANCELED" ? "cancelado" : e.event === "PAYMENT_PARTIALLY_REFUNDED" ? "revisar" : null;
  return { checkoutId: id, hint };
}

/** Última página da contratação em andamento da loja que ainda interessa conferir. */
export async function currentCheckout(storeId: string): Promise<{ asaas_id: string } | null> {
  const r = await (await admin()).from("mdm_checkouts").select("asaas_id").eq("store_id", storeId).in("status", ["aberto", "expirado", "revisar"])
    .not("asaas_id", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (r.error) throw new Error(r.error.message);
  return r.data;
}
