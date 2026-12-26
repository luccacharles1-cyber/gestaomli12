import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Pix e cartão das parcelas pela conta Asaas da loja. Conexão: só o proprietário. Gerar ou cancelar: permissão de recebimentos.
 *  Cartão é sempre digitado na página do Asaas: número e senha nunca passam pelo sistema. */
type Ctx = { rpc: (fn: never, a: never) => PromiseLike<{ data: unknown; error: unknown }> };
async function allowed(db: unknown, fn: string, args: Record<string, unknown>, message: string) {
  const r = await (db as Ctx).rpc(fn as never, args as never);
  if (r.error || r.data !== true) throw new Error(message);
}
const owner = (db: unknown, storeId: string) => allowed(db, "is_store_owner", { _store_id: storeId }, "Somente o proprietário gerencia a integração.");
const payments = (db: unknown, storeId: string) => allowed(db, "has_store_permission", { _store_id: storeId, _perm: "register_payments" }, "Sem permissão para cobrar parcelas.");
async function admin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
}
function must<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) { console.error("asaas db", r.error.message); throw new Error("Não foi possível gravar. Tente de novo."); }
  return r.data;
}
const now = () => new Date().toISOString();

async function clientFor(db: any, storeId: string) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const c = must<any>(await db.from("asaas_connections").select("*").eq("store_id", storeId).maybeSingle()); // eslint-disable-line @typescript-eslint/no-explicit-any
  const k = c && must<any>(await db.from("asaas_credentials").select("api_key_enc").eq("store_id", storeId).maybeSingle()); // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!c || !k) throw new Error("Conecte a conta do Asaas em MDM → Inadimplência.");
  const { asaasClient, decrypt } = await import("./asaas.server");
  return { conn: c, call: asaasClient(c.environment, decrypt(k.api_key_enc, storeId)) };
}

/** Confere a chave no Asaas, cadastra o aviso de pagamento, guarda cifrada e ativa. */
export const asaasConnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({
    storeId: z.string().uuid(), environment: z.enum(["producao", "sandbox"]), apiKey: z.string().trim().min(20).max(500).regex(/^\S+$/),
    email: z.string().trim().email().max(160), accountId: z.string().uuid(), reminders: z.boolean(),
  }))
  .handler(async ({ data, context }) => {
    await owner(context.supabase, data.storeId);
    const base = (process.env["VITE_PUBLIC_APP_URL"] ?? "").trim().replace(/\/+$/, "");
    if (!base.startsWith("https://")) throw new Error("Configure o endereço público do sistema (VITE_PUBLIC_APP_URL, com https). Sem ele o Asaas não consegue avisar os pagamentos.");
    const db = await admin();
    const acc = must(await db.from("financial_accounts").select("id").eq("id", data.accountId).eq("store_id", data.storeId).eq("active", true).maybeSingle());
    if (!acc) throw new Error("Escolha uma conta ativa do Financeiro.");
    const { asaasClient, encrypt, ensureWebhook, hashToken, newToken } = await import("./asaas.server");
    const old = must<any>(await db.from("asaas_connections").select("environment, key_last4").eq("store_id", data.storeId).maybeSingle()); // eslint-disable-line @typescript-eslint/no-explicit-any
    if (old && (old.environment !== data.environment || old.key_last4 !== data.apiKey.slice(-4))) {
      const open = must<unknown[]>(await db.from("asaas_charges").select("id").eq("store_id", data.storeId).in("status", ["criando", "pendente", "confirmado"]).limit(1));
      if (open.length) throw new Error("Há cobranças em andamento na conta atual. Cancele ou aguarde antes de trocar a chave.");
    }
    const enc = encrypt(data.apiKey, data.storeId);
    const call = asaasClient(data.environment, data.apiKey);
    const info = await call<{ name?: string; companyName?: string }>("GET", "/myAccount/commercialInfo/");
    const token = newToken();
    await ensureWebhook(call, `${base}/api/public/asaas/webhook?loja=${data.storeId}`, data.email, token);
    must(await db.from("asaas_connections").upsert({
      store_id: data.storeId, environment: data.environment, key_last4: data.apiKey.slice(-4), holder: info.companyName || info.name || null,
      account_id: data.accountId, reminders: data.reminders, active: true, tested_at: now(), updated_at: now(),
    }));
    must(await db.from("asaas_credentials").upsert({ store_id: data.storeId, api_key_enc: enc, webhook_token_hash: hashToken(token), updated_at: now() }));
    return { ok: true };
  });

/** Testa, liga ou desliga. Desligar só impede cobranças novas: as já emitidas continuam valendo e recebendo baixa. */
export const asaasUpdate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), action: z.enum(["testar", "ligar", "desligar"]) }))
  .handler(async ({ data, context }) => {
    await owner(context.supabase, data.storeId);
    const db = await admin();
    if (data.action !== "desligar") await (await clientFor(db, data.storeId)).call("GET", "/myAccount/commercialInfo/");
    must(await db.from("asaas_connections").update({
      updated_at: now(), ...(data.action === "desligar" ? {} : { tested_at: now() }), ...(data.action === "testar" ? {} : { active: data.action === "ligar" }),
    }).eq("store_id", data.storeId));
    return { ok: true };
  });

export const asaasCreateCharge = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), installmentId: z.string().uuid(), method: z.enum(["pix", "cartao_credito", "cartao_debito"]) }))
  .handler(async ({ data, context }) => {
    await payments(context.supabase, data.storeId);
    const db = await admin();
    const { conn, call } = await clientFor(db, data.storeId);
    if (!conn.active) throw new Error("O Asaas está desligado em MDM → Inadimplência.");
    const rule = must<any>(await db.from("mdm_billing_methods").select("enabled").eq("store_id", data.storeId).eq("method", data.method).maybeSingle()); // eslint-disable-line @typescript-eslint/no-explicit-any
    if (rule?.enabled === false) throw new Error("Esta forma de pagamento está desligada nas regras de cobrança.");
    const i = must<any>(await db.from("credit_installments") // eslint-disable-line @typescript-eslint/no-explicit-any
      .select("id, number, amount, paid_amount, due_date, status, credit_contracts!inner(status, client_id, sales!inner(status, receipt_number))")
      .eq("id", data.installmentId).eq("store_id", data.storeId).maybeSingle());
    const k = i?.credit_contracts;
    if (!i || !["aberto", "parcial"].includes(i.status) || k.status !== "ativo" || k.sales.status !== "concluida") throw new Error("Esta parcela não está em aberto.");
    const { toCents, centsToDecimal } = await import("./money");
    const { todayISO } = await import("./format");
    const amount = centsToDecimal(toCents(i.amount) - toCents(i.paid_amount));
    const c = k.client_id && must<any>(await db.from("clients").select("id, name, document, whatsapp, email").eq("id", k.client_id).eq("store_id", data.storeId).maybeSingle()); // eslint-disable-line @typescript-eslint/no-explicit-any
    const doc = String(c?.document ?? "").replace(/\D/g, "");
    if (doc.length !== 11 && doc.length !== 14) throw new Error("O Asaas exige o CPF ou CNPJ do cliente. Complete o cadastro.");

    // Reserva a parcela antes de chamar o Asaas (índice único): cliques repetidos caem na mesma cobrança.
    const today = todayISO();
    const sel = () => db.from("asaas_charges").select("*").eq("installment_id", i.id).in("status", ["criando", "pendente"]).maybeSingle();
    let ch = must<any>(await sel()); // eslint-disable-line @typescript-eslint/no-explicit-any
    if (!ch) {
      const ins = await db.from("asaas_charges").insert({
        store_id: data.storeId, installment_id: i.id, environment: conn.environment, method: data.method, amount, due_date: i.due_date < today ? today : i.due_date, created_by: context.userId,
      }).select("*").single();
      ch = ins.error?.code === "23505" ? must(await sel()) : must(ins);
    }
    if (!ch) throw new Error("Outra pessoa acabou de mexer nesta cobrança. Tente de novo.");
    if (toCents(ch.amount) !== toCents(amount)) throw new Error("O saldo da parcela mudou depois da cobrança. Cancele a atual e gere outra.");
    if (ch.method !== data.method) throw new Error("Já existe uma cobrança em outra forma de pagamento. Cancele a atual para trocar.");
    const card = data.method !== "pix";
    if (ch.status === "pendente" && (card ? ch.invoice_url : ch.pix_payload)) return { ok: true };

    const { AsaasError, findOrCreatePayment } = await import("./asaas.server");
    try {
      const key = { store_id: data.storeId, client_id: c.id, environment: conn.environment, key_last4: conn.key_last4 };
      const known = must<any>(await db.from("asaas_customers").select("asaas_id, reminders").match(key).maybeSingle()); // eslint-disable-line @typescript-eslint/no-explicit-any
      let customer = known?.asaas_id as string | undefined;
      if (!customer) {
        const found = await call<{ data?: Array<{ id: string; deleted?: boolean }> }>("GET", `/customers?externalReference=${c.id}`);
        customer = found.data?.find((x) => !x.deleted)?.id;
      }
      const phone = String(c.whatsapp ?? "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
      const person = { name: c.name, cpfCnpj: doc, externalReference: c.id, notificationDisabled: !conn.reminders, ...(phone ? { mobilePhone: phone } : {}), ...(c.email ? { email: c.email } : {}) };
      if (!customer) customer = (await call<{ id: string }>("POST", "/customers", person)).id;
      else if (known?.reminders !== conn.reminders) await call("PUT", `/customers/${customer}`, person);
      if (known?.asaas_id !== customer || known?.reminders !== conn.reminders) must(await db.from("asaas_customers").upsert({ ...key, asaas_id: customer, reminders: conn.reminders }));

      const pay = await findOrCreatePayment(call, {
        reference: ch.id, customer, value: Number(ch.amount), dueDate: ch.due_date < today ? today : ch.due_date, description: `Parcela ${i.number} da venda nº ${k.sales.receipt_number ?? "—"}`, card,
      });
      must(await db.from("asaas_charges").update({ asaas_payment_id: pay.id, invoice_url: pay.invoiceUrl ?? null, status: "pendente", updated_at: now() }).eq("id", ch.id).eq("status", "criando"));
      if (card) return { ok: true };
      const qr = await call<{ payload: string }>("GET", `/payments/${pay.id}/pixQrCode`);
      must(await db.from("asaas_charges").update({ pix_payload: qr.payload, updated_at: now() }).eq("id", ch.id));
      return { ok: true };
    } catch (e) {
      // Recusa clara antes de existir cobrança: libera a parcela. Sem resposta: mantém a reserva, e a próxima tentativa procura no Asaas.
      if (e instanceof AsaasError && !e.uncertain)
        await db.from("asaas_charges").update({ status: "cancelada", note: e.message.slice(0, 300), updated_at: now() }).eq("id", ch.id).eq("status", "criando");
      throw e;
    }
  });

export const asaasCancelCharge = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), chargeId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    await payments(context.supabase, data.storeId);
    const db = await admin();
    const ch = must<any>(await db.from("asaas_charges").select("*").eq("id", data.chargeId).eq("store_id", data.storeId).maybeSingle()); // eslint-disable-line @typescript-eslint/no-explicit-any
    if (!ch || !["criando", "pendente"].includes(ch.status)) throw new Error("Esta cobrança não está mais em aberto.");
    const { call } = await clientFor(db, data.storeId);
    let id = ch.asaas_payment_id as string | null;
    if (!id) id = (await call<{ data?: Array<{ id: string; deleted?: boolean }> }>("GET", `/payments?externalReference=${ch.id}`)).data?.find((x) => !x.deleted)?.id ?? null;
    if (id) {
      const { AsaasError } = await import("./asaas.server");
      try { await call("DELETE", `/payments/${id}`); } catch (e) { if (!(e instanceof AsaasError && e.status === 404)) throw e; }
    }
    must(await db.from("asaas_charges").update({ status: "cancelada", updated_at: now() }).eq("id", ch.id).in("status", ["criando", "pendente"]));
    return { ok: true };
  });
