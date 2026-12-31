// Pagamento dos pacotes do MDM pelo Asaas Checkout (SOMENTE SERVIDOR), na conta da plataforma: MDM_ASAAS_API_KEY.
// Não confundir com asaas.functions.ts, que cobra as parcelas dos clientes na conta de cada loja.
import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import { AsaasError, asaasClient, type AsaasEnv, type Call } from "./asaas.server";
import { packageInstallments, type PayMethod } from "./mdm-packages";
import { validTaxId } from "./mdm";
import { toCents } from "./money";

export type Hint = "expirado" | "cancelado" | "revisar" | null;
/** Eventos oficiais do Asaas → o que fazem aqui. null = só ler as cobranças na API, que dizem a situação (checkoutState).
 *  Estorno parcial precisa da dica porque a cobrança continua como recebida. */
export const EVENT_MAP: Record<string, Hint> = {
  CHECKOUT_PAID: null, CHECKOUT_CANCELED: "cancelado", CHECKOUT_EXPIRED: "expirado",
  PAYMENT_CONFIRMED: null, PAYMENT_RECEIVED: null, PAYMENT_OVERDUE: null, PAYMENT_DELETED: null, PAYMENT_RESTORED: null,
  PAYMENT_CREDIT_CARD_CAPTURE_REFUSED: null, PAYMENT_REPROVED_BY_RISK_ANALYSIS: null,
  PAYMENT_REFUNDED: null, PAYMENT_REFUND_IN_PROGRESS: null, PAYMENT_PARTIALLY_REFUNDED: "revisar",
  PAYMENT_CHARGEBACK_REQUESTED: null, PAYMENT_CHARGEBACK_DISPUTE: null, PAYMENT_AWAITING_CHARGEBACK_REVERSAL: null,
};
export const MDM_ASAAS_EVENTS = Object.keys(EVENT_MAP);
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

export type Billing = { name: string; document: string; email: string; phone: string };
/** Dados de cobrança do contato informado na contratação. Lança o que falta: o Asaas exige nome e CPF/CNPJ. */
export function billingData(contact: Record<string, string | undefined>): Billing {
  const document = (contact["documento"] ?? "").replace(/\D/g, "");
  const phone = (contact["telefone"] ?? "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  const name = contact["razao_social"]?.trim() || contact["responsavel"]?.trim() || "";
  const email = contact["email"]?.trim() ?? "";
  if (!name) throw new Error("Informe o nome completo ou a razão social para o pagamento.");
  if (!validTaxId(document)) throw new Error("CPF ou CNPJ inválido. Confira os números.");
  if (!z.string().email().safeParse(email).success) throw new Error("Informe um e-mail válido para o pagamento.");
  if (phone.length < 10 || phone.length > 11) throw new Error("Informe um telefone com DDD para o pagamento.");
  return { name, document, email, phone };
}
type AsaasCustomer = { id: string; deleted?: boolean };
/** Cliente da loja no Asaas: reaproveita o vínculo que ainda vale, procura antes de criar e atualiza se os dados mudaram. */
export async function ensureCustomer(a: MdmAsaas, storeId: string, b: Billing, client?: Db): Promise<string> {
  const db = client ?? (await admin());
  const hash = createHmac("sha256", a.webhookToken).update([b.name, b.document, b.email, b.phone].join("|")).digest("hex");
  const body = { name: b.name, cpfCnpj: b.document, email: b.email, mobilePhone: b.phone, externalReference: `mdm:${storeId}`, notificationDisabled: true };
  const k = await db.from("mdm_asaas_customers").select("asaas_id, data_hash").eq("store_id", storeId).eq("key_tag", a.keyTag).maybeSingle();
  if (k.error) throw new Error("Não foi possível ler o cadastro de cobrança. Tente de novo.");
  let id: string | null = null;
  if (k.data) {
    try {
      const c = await a.call<AsaasCustomer>("GET", `/customers/${encodeURIComponent(k.data.asaas_id)}`);
      if (!c.deleted) id = c.id;
    } catch (e) { if (!(e instanceof AsaasError) || e.status !== 404) throw e; }
    if (id && k.data.data_hash === hash) return id;
  }
  if (!id) {
    // Depois de um tempo esgotado o cadastro pode já existir: a API aceita duplicados, então procura antes.
    const found = await a.call<{ data?: AsaasCustomer[] }>("GET", `/customers?externalReference=${encodeURIComponent(`mdm:${storeId}`)}`);
    id = found.data?.find((x) => !x.deleted)?.id ?? null;
  }
  if (id) await a.call("PUT", `/customers/${encodeURIComponent(id)}`, body);
  else id = (await a.call<AsaasCustomer>("POST", "/customers", body)).id;
  const s = await db.from("mdm_asaas_customers").upsert({ store_id: storeId, key_tag: a.keyTag, environment: a.environment, asaas_id: id, data_hash: hash, updated_at: new Date().toISOString() });
  if (s.error) throw new Error("Não foi possível guardar o cadastro de cobrança. Tente de novo.");
  return id!;
}

export type CheckoutOrder = { method: PayMethod; amount: number | string; quantity: number; name: string; term: number };
/** Corpo do Asaas Checkout: valor fechado do pacote; no cartão, a loja escolhe as parcelas até o limite do pacote. */
export function checkoutBody(o: CheckoutOrder, reference: string, base: string, maxInstallments: number, customer?: string) {
  const back = `${base}/app/mdm/dashboard?secao=mensalidade`;
  const n = o.method === "cartao" ? packageInstallments(o.quantity, maxInstallments) : 1;
  return {
    billingTypes: [o.method === "cartao" ? "CREDIT_CARD" : "PIX"],
    chargeTypes: n > 1 ? ["DETACHED", "INSTALLMENT"] : ["DETACHED"],
    minutesToExpire: EXPIRE_MINUTES,
    externalReference: reference,
    ...(customer ? { customer } : {}),
    callback: { successUrl: `${back}&pagamento=retorno`, cancelUrl: back, expiredUrl: back },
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
    // Contato gravado na contratação, nunca o do navegador nesta hora.
    const sub = await db.from("mdm_subscriptions").select("contact").eq("store_id", storeId).eq("status", "aguardando_pagamento").maybeSingle();
    if (sub.error || !sub.data) throw new Error("Contratação não encontrada. Atualize a página.");
    const customer = await ensureCustomer(a, storeId, billingData(sub.data.contact ?? {}));
    const s = await db.from("mdm_settings").select("card_max_installments").eq("id", 1).maybeSingle();
    if (s.error) throw dbError("mdm asaas", s.error);
    const expires = new Date(Date.now() + EXPIRE_MINUTES * 60_000).toISOString();
    let r: { id?: string; link?: string };
    try {
      r = await a.call<{ id?: string; link?: string }>("POST", "/checkouts", checkoutBody(o, o.id, a.base, s.data?.card_max_installments ?? 1, customer));
    } catch (e) {
      // Recusa da conta da plataforma (cadastro, chave Pix, checkout desabilitado): o motivo fica para a equipe, o cliente vê o próximo passo.
      if (e instanceof AsaasError && !e.uncertain) throw new CheckoutUnavailable(e.message);
      throw e;
    }
    if (!r.id) throw new AsaasError("O Asaas não devolveu a página de pagamento. Tente de novo.", true);
    const url = checkoutUrl(a.environment, r.id, r.link);
    const saved = await db.rpc("mdm_checkout_opened", { _id: o.id, _asaas_id: r.id, _url: url, _expires_at: expires });
    if (saved.error) throw dbError("mdm asaas", saved.error);
    await db.rpc("mdm_checkout_refs", { _asaas_id: r.id, _payment_ids: [], _customer_id: customer });
    return url;
  } catch (e) {
    // O link não chegou a ninguém: mesmo que a página exista no Asaas, não há como pagá-la. Libera para tentar de novo.
    await db.rpc("mdm_checkout_failed", { _id: o.id, _note: e instanceof CheckoutUnavailable ? e.detail : (e as Error).message });
    if (e instanceof CheckoutUnavailable) console.error("mdm asaas checkout recusado", e.detail);
    throw e;
  }
}

/** O Asaas recusou abrir a página por causa da conta da plataforma: nada que o cliente possa corrigir. */
export class CheckoutUnavailable extends Error {
  constructor(readonly detail: string) {
    super("Não foi possível abrir a página de pagamento agora. Nada foi cobrado. Tente de novo em alguns minutos; se continuar, fale com a equipe.");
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

/** Lê o Asaas e aplica no banco. `hint` vem do aviso e só vale se as cobranças não disserem outra coisa. */
export async function syncCheckout(a: MdmAsaas, checkoutId: string, hint: Hint = null): Promise<string> {
  const db = await admin();
  const c = await db.from("mdm_checkouts").select("amount, environment").eq("asaas_id", checkoutId).maybeSingle();
  if (c.error) throw new Error(c.error.message);
  if (!c.data || c.data.environment !== a.environment) return "ignorado";
  const list = await a.call<{ data?: Pay[] }>("GET", `/payments?checkoutSession=${encodeURIComponent(checkoutId)}&limit=100`);
  const s = checkoutState(checkoutId, list.data ?? [], c.data.amount);
  const ids = (list.data ?? []).filter((p) => p.checkoutSession === checkoutId && typeof p.id === "string").map((p) => p.id);
  if (ids.length) await db.rpc("mdm_checkout_refs", { _asaas_id: checkoutId, _payment_ids: ids, _customer_id: null });
  const state = hint === "revisar" && s.state === "pago" ? "revisar" : s.state === "pendente" && (hint === "expirado" || hint === "cancelado") ? hint : s.state;
  const r = await db.rpc("mdm_checkout_apply", { _asaas_id: checkoutId, _state: state, _paid: s.paid });
  if (r.error) throw new Error(r.error.message);
  return r.data as string;
}

/** Aviso do Asaas → página de pagamento a conferir. null = aviso de outra coisa (a conta pode ter outras cobranças). */
export type CheckoutEvent = { eventId: string; type: string; checkoutId: string; paymentId: string | null; hint: Hint };
export function parseCheckoutEvent(body: unknown): CheckoutEvent | null {
  const e = body as { id?: unknown; event?: unknown; checkout?: { id?: unknown }; payment?: { id?: unknown; checkoutSession?: unknown } } | null;
  if (!e || typeof e.event !== "string" || !Object.hasOwn(EVENT_MAP, e.event)) return null;
  if (typeof e.id !== "string" || !e.id || e.id.length > 200) return null;
  const id = e.event.startsWith("CHECKOUT_") ? e.checkout?.id : e.payment?.checkoutSession;
  if (typeof id !== "string" || !/^[\w-]{1,100}$/.test(id)) return null;
  return { eventId: e.id, type: e.event, checkoutId: id, paymentId: typeof e.payment?.id === "string" ? e.payment.id.slice(0, 100) : null, hint: EVENT_MAP[e.event]! };
}

/** Última página da contratação em andamento da loja que ainda interessa conferir. */
export async function currentCheckout(storeId: string): Promise<{ asaas_id: string } | null> {
  const r = await (await admin()).from("mdm_checkouts").select("asaas_id").eq("store_id", storeId).in("status", ["aberto", "expirado", "revisar"])
    .not("asaas_id", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

/** Guarda o aviso, confere no Asaas e marca o resultado. Aviso já processado não repete nada; com erro, a próxima entrega tenta de novo. */
export async function handleEvent(a: MdmAsaas, e: CheckoutEvent): Promise<string> {
  const db = await admin();
  // Página que não é nossa (a conta pode ter outros checkouts): nem guarda.
  const own = await db.from("mdm_checkouts").select("id").eq("asaas_id", e.checkoutId).maybeSingle();
  if (own.error) throw new Error(own.error.message);
  if (!own.data) return "ignorado";
  const r = await db.rpc("mdm_asaas_event_receive", { _event_id: e.eventId, _environment: a.environment, _type: e.type, _checkout_id: e.checkoutId, _payment_id: e.paymentId });
  if (r.error) throw new Error(r.error.message);
  if (r.data !== true) return "duplicado";
  try {
    const result = await syncCheckout(a, e.checkoutId, e.hint);
    const f = await db.rpc("mdm_asaas_event_finish", { _event_id: e.eventId, _ok: true, _result: result });
    if (f.error) throw new Error(f.error.message);
    if (result === "pago") await activateAfterPayment(e.checkoutId);
    return result;
  } catch (err) {
    await db.rpc("mdm_asaas_event_finish", { _event_id: e.eventId, _ok: false, _result: (err as Error).message });
    throw err;
  }
}

/** Tarefa agendada: reprocessa avisos com erro, confere páginas em aberto e tenta de novo as ativações pendentes. Nunca cobra. */
export async function reconcile(a: MdmAsaas): Promise<{ events: number; checkouts: number; errors: number; activated: number }> {
  const db = await admin();
  const out = { events: 0, checkouts: 0, errors: 0, activated: 0 };
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const ev = await db.from("mdm_asaas_events").select("event_id, event_type, checkout_id, payment_id").neq("status", "processado").eq("environment", a.environment)
    .lt("attempts", 50).lt("received_at", ago(2)).order("received_at").limit(20);
  if (ev.error) throw new Error(ev.error.message);
  for (const e of ev.data) {
    try {
      await handleEvent(a, { eventId: e.event_id, type: e.event_type, checkoutId: e.checkout_id, paymentId: e.payment_id, hint: EVENT_MAP[e.event_type] ?? null });
      out.events++;
    } catch { out.errors++; }
  }
  // Em aberto há mais de 10 min (aviso perdido) ou vencida no último dia (pagamento de última hora).
  const co = await db.from("mdm_checkouts").select("asaas_id, status, expires_at").eq("environment", a.environment).in("status", ["aberto", "expirado"])
    .not("asaas_id", "is", null).lt("created_at", ago(10)).gt("expires_at", ago(1440)).order("created_at").limit(20);
  if (co.error) throw new Error(co.error.message);
  for (const c of co.data) {
    try { await syncCheckout(a, c.asaas_id, c.status === "aberto" && Date.parse(c.expires_at) < Date.now() ? "expirado" : null); out.checkouts++; } catch { out.errors++; }
  }
  const p = await db.rpc("mdm_provision_pending");
  if (p.error) throw new Error(p.error.message);
  out.activated = p.data as number;
  // Os que ainda não têm organização: cria ou reaproveita a da loja na NinjaOne (0087).
  const { provisionPending } = await import("./mdm-provision.server");
  const q = await provisionPending();
  out.activated += q.activated;
  out.errors += q.failed;
  return out;
}

/** Pagamento confirmado: tenta ativar na hora. Falhar aqui nunca desfaz o pagamento; a tarefa agendada tenta de novo. */
export async function activateAfterPayment(checkoutId: string): Promise<string> {
  try {
    const c = await (await admin()).from("mdm_checkouts").select("subscription_id").eq("asaas_id", checkoutId).maybeSingle();
    if (c.error || !c.data) return "nada";
    const { provisionSubscription } = await import("./mdm-provision.server");
    return await provisionSubscription(c.data.subscription_id);
  } catch (e) {
    console.error("mdm provisionamento", (e as Error).message);
    return "falha";
  }
}
