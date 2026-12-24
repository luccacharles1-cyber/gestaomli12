// MDM — camada de integração (SOMENTE SERVIDOR). Nada aqui é enviado ao navegador.
//
// Pagamento: o projeto ainda não tem provedor de pagamento. O webhook /api/public/mdm/payment-webhook aceita
// eventos já NORMALIZADOS (formato abaixo) assinados com HMAC-SHA256 do corpo bruto usando
// MDM_PAYMENT_WEBHOOK_SECRET (cabeçalho X-MLI-Signature: sha256=<hex>). Quando o provedor for escolhido,
// escreve-se um adaptador que valida a assinatura própria dele e converte o evento para NormalizedPaymentEvent.
// Sem MDM_PAYMENT_PROVIDER + segredo, o webhook responde 503 e a contratação fica em atendimento manual.
//
// Fornecedor de MDM: nenhum foi definido. `mdmVendor()` devolve null até existir um adaptador registrado em
// VENDORS e as variáveis MDM_VENDOR / MDM_VENDOR_API_KEY no servidor. Esta versão só lê a quantidade de
// aparelhos vinculados — não há comandos remotos (bloqueio, apagar, localizar etc.).

export type NormalizedPaymentEvent = {
  event_id: string;
  type?: string;
  occurred_at: string; // ISO
  status: "pendente" | "pago" | "falhou" | "estornado";
  payment_id: string;
  subscription_ref?: string; // id da assinatura no Gestão (enviado ao provedor como referência externa)
  provider_subscription_id?: string;
  amount?: string | number;
  period_end?: string; // AAAA-MM-DD
  next_charge_date?: string; // AAAA-MM-DD
};

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

export function paymentConfig(env: Record<string, string | undefined>) {
  const provider = env["MDM_PAYMENT_PROVIDER"]?.trim() || null;
  const secret = env["MDM_PAYMENT_WEBHOOK_SECRET"]?.trim() || null;
  // Checkout: precisa de um adaptador do provedor escolhido. Até lá, só atendimento manual.
  return {
    provider,
    secret,
    webhookReady: !!provider && !!secret,
    checkoutReady: false as boolean,
  };
}

export async function verifySignature(
  raw: string,
  header: string | null,
  secret: string,
): Promise<boolean> {
  const m = header ? /^sha256=([0-9a-f]{64})$/i.exec(header.trim()) : null;
  if (!m || !secret) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expected = hex(await crypto.subtle.sign("HMAC", key, enc.encode(raw)));
  const got = (m[1] ?? "").toLowerCase();
  let diff = expected.length ^ got.length;
  for (let i = 0; i < Math.min(expected.length, got.length); i++)
    diff |= expected.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

const STATUSES = new Set(["pendente", "pago", "falhou", "estornado"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Confere o formato do evento normalizado; devolve null se faltar algo essencial. */
export function parseEvent(body: unknown): NormalizedPaymentEvent | null {
  const e = body as Record<string, unknown> | null;
  if (!e || typeof e !== "object") return null;
  const str = (k: string) =>
    typeof e[k] === "string" && (e[k] as string).trim() ? (e[k] as string).trim() : undefined;
  const event_id = str("event_id"),
    payment_id = str("payment_id"),
    occurred_at = str("occurred_at"),
    status = str("status");
  if (
    !event_id ||
    !payment_id ||
    !occurred_at ||
    !status ||
    !STATUSES.has(status) ||
    Number.isNaN(Date.parse(occurred_at))
  )
    return null;
  const subscription_ref = str("subscription_ref"),
    provider_subscription_id = str("provider_subscription_id");
  if (!subscription_ref && !provider_subscription_id) return null;
  const period_end = str("period_end"),
    next_charge_date = str("next_charge_date");
  if ((period_end && !DATE.test(period_end)) || (next_charge_date && !DATE.test(next_charge_date)))
    return null;
  const amount =
    typeof e["amount"] === "number" || typeof e["amount"] === "string"
      ? (e["amount"] as number | string)
      : undefined;
  return {
    event_id,
    payment_id,
    occurred_at,
    status: status as NormalizedPaymentEvent["status"],
    ...(str("type") ? { type: str("type")! } : {}),
    ...(subscription_ref ? { subscription_ref } : {}),
    ...(provider_subscription_id ? { provider_subscription_id } : {}),
    ...(amount !== undefined ? { amount } : {}),
    ...(period_end ? { period_end } : {}),
    ...(next_charge_date ? { next_charge_date } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Fornecedor de MDM
export interface MdmVendor {
  name: string;
  /** Aparelhos vinculados à organização da loja no fornecedor. */
  countDevices(orgId: string): Promise<number>;
}
type VendorFactory = (env: Record<string, string | undefined>) => MdmVendor | null;
/** Adaptadores disponíveis. Vazio de propósito: nenhum fornecedor foi validado (revenda/locação) ainda. */
const VENDORS: Record<string, VendorFactory> = {};

export function mdmVendor(env: Record<string, string | undefined>): MdmVendor | null {
  const key = env["MDM_VENDOR"]?.trim().toLowerCase();
  if (!key || !env["MDM_VENDOR_API_KEY"]) return null;
  return VENDORS[key]?.(env) ?? null;
}
