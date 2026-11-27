/** Digits-only E.164 key used to match contacts and avoid duplicates (Brazil DDI added to local numbers). */
export function normalizePhone(phone: string | null | undefined): string | null {
  let d = (phone ?? "").replace(/\D/g, "");
  if (d.length < 10) return null;
  if (d.length <= 11) d = `55${d}`;
  return d;
}

/** Meta allows free-form replies only within 24h of the customer's last message. */
export const WINDOW_MS = 24 * 60 * 60 * 1000;
export function windowOpen(lastInboundAt: string | null | undefined, now = Date.now()): boolean {
  if (!lastInboundAt) return false;
  return now - new Date(lastInboundAt).getTime() < WINDOW_MS;
}

/** Number of positional {{n}} variables in a template body. */
export function templateVarCount(body: string | null | undefined): number {
  const nums = [...(body ?? "").matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
  return nums.length ? Math.max(...nums) : 0;
}

export const MSG_STATUS_LABEL: Record<string, string> = {
  pending: "Pendente", accepted: "Aceita pela Meta", sent: "Enviada", delivered: "Entregue",
  read: "Lida", failed: "Falhou", unknown: "Resultado incerto", received: "Recebida",
};

export const SUPPORTED_TYPES = ["text", "image", "button", "interactive", "reaction", "location"];

/**
 * Chave para comparar telefones (igual a public.wa_phone_key no banco): a Meta entrega celulares
 * brasileiros sem o nono dígito (55 + DDD + 8), e o CRM costuma guardar com ele.
 */
export function phoneKey(phone: string | null | undefined): string | null {
  const d = normalizePhone(phone);
  if (!d) return null;
  return d.startsWith("55") && (d.length === 12 || d.length === 13) ? `55${d.slice(2, 4)}${d.slice(-8)}` : d;
}

/** Mensagem enviada pelo app WhatsApp Business (celular ou WhatsApp Web) da loja, não pelo CRM. */
export function sentFromPhone(m: { direction: string; sent_by?: string | null; client_token?: string | null }): boolean {
  return m.direction === "out" && !m.sent_by && !m.client_token;
}

/**
 * Origem de uma mensagem enviada pela loja, para a conversa:
 * CRM com o membro que enviou (sent_by), ou o app WhatsApp Business (celular/Web), que a Meta não identifica.
 */
export function outboundOrigin(m: { direction: string; sent_by?: string | null; client_token?: string | null }, members: Array<{ user_id: string; email: string | null }>): string | null {
  if (m.direction !== "out") return null;
  if (m.sent_by) return `pelo CRM · ${members.find((x) => x.user_id === m.sent_by)?.email ?? "membro da equipe"}`;
  if (!m.client_token) return "pelo celular/WhatsApp Web";
  return "pelo CRM";
}
