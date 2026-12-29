// Asaas (SOMENTE SERVIDOR). A chave da loja é cifrada com BILLING_ENCRYPTION_KEY (AES-256-GCM) e nunca volta ao navegador.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { secretBox } from "./secret-box.server";

export type AsaasEnv = "producao" | "sandbox";
const BASE: Record<AsaasEnv, string> = { producao: "https://api.asaas.com/v3", sandbox: "https://api-sandbox.asaas.com/v3" };

const box = secretBox(
  "BILLING_ENCRYPTION_KEY",
  "A cobrança por Pix ainda não foi configurada no servidor (BILLING_ENCRYPTION_KEY, com 32 caracteres ou mais).",
  "Não foi possível abrir a chave do Asaas. Conecte de novo.",
);
/** A loja entra como dado autenticado: uma chave copiada para outra loja não abre. */
export const encrypt = (text: string, storeId: string) => box.encrypt(text, storeId);
export const decrypt = (enc: string, storeId: string) => box.decrypt(enc, storeId);
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
export const newToken = () => randomBytes(32).toString("hex");
export function tokenMatches(token: string | null, hash: string): boolean {
  if (!token) return false;
  const a = Buffer.from(hashToken(token)), b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class AsaasError extends Error {
  /** uncertain: sem resposta conclusiva; a operação pode ter acontecido no Asaas. */
  constructor(message: string, readonly uncertain: boolean, readonly status = 0) { super(message); }
}
export type Call = <T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown) => Promise<T>;

export function asaasClient(env: AsaasEnv, apiKey: string, f: typeof fetch = fetch): Call {
  return async <T>(method: string, path: string, body?: unknown) => {
    let r: Response;
    try {
      r = await f(BASE[env] + path, {
        method,
        headers: { "Content-Type": "application/json", "User-Agent": "gestao-mli", access_token: apiKey },
        signal: AbortSignal.timeout(8000),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new AsaasError("O Asaas não respondeu. Tente de novo em instantes.", true);
    }
    const j = (await r.json().catch(() => null)) as (T & { errors?: Array<{ description?: string }> }) | null;
    if (r.ok && j) return j;
    if (r.status === 401) throw new AsaasError("O Asaas recusou a chave. Confira a chave e o ambiente (Produção ou Sandbox).", false, 401);
    if (r.status === 403) throw new AsaasError("A chave do Asaas não tem permissão para esta operação.", false, 403);
    const msg = j?.errors?.[0]?.description;
    throw new AsaasError(msg ? `Asaas: ${msg}` : "O Asaas não concluiu a operação.", r.ok || r.status >= 500, r.status);
  };
}

export const WEBHOOK_EVENTS = ["PAYMENT_CONFIRMED", "PAYMENT_RECEIVED", "PAYMENT_REFUNDED", "PAYMENT_PARTIALLY_REFUNDED", "PAYMENT_CHARGEBACK_REQUESTED", "PAYMENT_DELETED"];
/** Cadastra (ou atualiza) o aviso de pagamento desta loja na conta dela. */
export async function ensureWebhook(call: Call, url: string, email: string, authToken: string, events: string[] = WEBHOOK_EVENTS): Promise<void> {
  const list = await call<{ data?: Array<{ id: string; url: string }> }>("GET", "/webhooks?limit=100");
  const body = { name: "Gestão MLI", url, email, enabled: true, interrupted: false, apiVersion: 3, authToken, sendType: "SEQUENTIALLY", events };
  const old = list.data?.find((w) => w.url === url);
  if (old) await call("PUT", `/webhooks/${old.id}`, body);
  else await call("POST", "/webhooks", body);
}

export type AsaasPayment = { id: string; invoiceUrl?: string; status?: string; deleted?: boolean; value?: number };
/** Procura antes de criar: depois de um tempo esgotado, a cobrança pode já existir no Asaas. */
export async function findOrCreatePayment(call: Call, p: { reference: string; customer: string; value: number; dueDate: string; description: string; card: boolean }): Promise<AsaasPayment> {
  const found = await call<{ data?: AsaasPayment[] }>("GET", `/payments?externalReference=${encodeURIComponent(p.reference)}`);
  const live = found.data?.find((x) => !x.deleted);
  return live ?? call<AsaasPayment>("POST", "/payments", {
    // Débito não existe como tipo próprio na criação: a fatura de CREDIT_CARD oferece as duas opções ao cliente.
    customer: p.customer, billingType: p.card ? "CREDIT_CARD" : "PIX", value: p.value, dueDate: p.dueDate, description: p.description, externalReference: p.reference,
  });
}

export type AsaasEvent = { id: string; type: string; paymentId: string; value: number | null; net: number | null; billing: string | null; paidOn: string | null; creditOn: string | null; reference: string | null };
type PaymentFields = Omit<AsaasEvent, "id" | "type">;
function paymentFields(p: Record<string, unknown>): PaymentFields | null {
  if (typeof p["id"] !== "string") return null;
  const date = (...k: string[]) => (k.map((x) => p[x]).find((x) => typeof x === "string" && /^\d{4}-\d{2}-\d{2}/.test(x)) as string | undefined)?.slice(0, 10) ?? null;
  const num = (k: string) => (typeof p[k] === "number" ? (p[k] as number) : null);
  return { paymentId: p["id"], value: num("value"), net: num("netValue"),
    billing: typeof p["billingType"] === "string" ? p["billingType"] : null, paidOn: date("clientPaymentDate", "confirmedDate", "paymentDate"), creditOn: date("creditDate", "estimatedCreditDate"),
    reference: typeof p["externalReference"] === "string" && /^[0-9a-f-]{36}$/i.test(p["externalReference"]) ? p["externalReference"] : null };
}
export function parseAsaasEvent(b: unknown): AsaasEvent | null {
  const e = b as { id?: unknown; event?: unknown; payment?: Record<string, unknown> } | null;
  if (!e || typeof e.id !== "string" || typeof e.event !== "string" || !e.payment) return null;
  const f = paymentFields(e.payment);
  return f && { id: e.id, type: e.event, ...f };
}

/** Situações do pagamento, lidas na API do Asaas, que comprovam cada aviso que mexe em dinheiro. */
const PROOF: Record<string, string[]> = {
  PAYMENT_RECEIVED: ["RECEIVED"],
  PAYMENT_CONFIRMED: ["CONFIRMED", "RECEIVED"],
  PAYMENT_REFUNDED: ["REFUNDED"],
};
export const needsProof = (type: string) => type in PROOF;
/** O aviso só diz o que aconteceu; valor, forma e datas vêm da consulta ao Asaas com a chave da loja.
 *  null = o Asaas não confirma o aviso (token vazado ou corpo forjado): nada é lançado. */
export function confirmWithPayment(e: AsaasEvent, payment: unknown): AsaasEvent | null {
  const p = payment as Record<string, unknown> | null;
  if (!p || p["deleted"] === true || p["id"] !== e.paymentId) return null;
  const ok = PROOF[e.type];
  if (!ok || typeof p["status"] !== "string" || !ok.includes(p["status"])) return null;
  const f = paymentFields(p);
  return f && { ...e, ...f, reference: f.reference ?? e.reference };
}
