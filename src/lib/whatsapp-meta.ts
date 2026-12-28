// Integração direta com a WhatsApp Cloud API (Meta), sem gateway intermediário.
// Funções puras e portáveis (Web Crypto), usadas pelo webhook e pelas server functions.

export const DEFAULT_GRAPH_VERSION = "v23.0";

export type GraphIds = { phoneNumberId?: string | undefined; businessAccountId?: string | undefined };

/**
 * Traduz as rotas usadas pelo app para a Graph API:
 *   /phone_number?...      -> /{phone_number_id}?...
 *   /messages              -> /{phone_number_id}/messages
 *   /message_templates?... -> /{waba_id}/message_templates?...
 *   /media/{id}            -> /{id}
 */
export function resolveGraphPath(path: string, ids: GraphIds): string {
  const [route, query] = splitQuery(path);
  const qs = query ? `?${query}` : "";
  const phone = () => {
    if (!ids.phoneNumberId) throw new Error("Número do WhatsApp não definido para esta loja (vincule um número em Configurações → Integrações).");
    return enc(ids.phoneNumberId);
  };
  if (route === "/phone_number") return `/${phone()}${qs}`;
  if (route === "/messages") return `/${phone()}/messages${qs}`;
  if (route === "/phone_numbers") {
    if (!ids.businessAccountId) throw new Error("Conta do WhatsApp Business não informada.");
    return `/${enc(ids.businessAccountId)}/phone_numbers${qs}`;
  }
  if (route === "/message_templates") {
    if (!ids.businessAccountId) throw new Error("Conta do WhatsApp Business desta loja não identificada (necessária para modelos).");
    return `/${enc(ids.businessAccountId)}/message_templates${qs}`;
  }
  const media = /^\/media\/([^/]+)$/.exec(route);
  if (media) return `/${media[1]}${qs}`;
  throw new Error(`Rota do WhatsApp desconhecida: ${route}`);
}

function splitQuery(path: string): [string, string] {
  const i = path.indexOf("?");
  return i < 0 ? [path, ""] : [path.slice(0, i), path.slice(i + 1)];
}
function enc(v: string) {
  return encodeURIComponent(v);
}

const encoder = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(body: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(body)));
}

/** Confere o cabeçalho X-Hub-Signature-256 (HMAC-SHA256 do corpo bruto com o App Secret). */
export async function verifyMetaSignature(rawBody: string, header: string | null, appSecret: string): Promise<boolean> {
  if (!header || !appSecret) return false;
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  if (!m) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody)));
  return timingSafeEqualHex(expected, (m[1] ?? "").toLowerCase());
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Resposta ao desafio de verificação (GET) que a Meta faz ao cadastrar o webhook. */
export function verificationChallenge(url: URL, verifyToken: string | undefined): string | null {
  if (!verifyToken) return null;
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  if (mode !== "subscribe" || token !== verifyToken || !challenge) return null;
  return challenge;
}

export type WebhookEvent = { delivery_id: string; event: string; payload: unknown };

type MetaChange = { field?: string; value?: Record<string, unknown> };
type MetaEntry = { id?: string; time?: number | string; changes?: MetaChange[] };

/**
 * Uma entrega da Meta pode trazer várias entradas e mudanças. Cada uma vira um evento
 * separado no formato que `wa_process_event` já lê (entry[0].changes[0]).
 * O delivery_id é derivado do hash do corpo: reenvios da Meta não duplicam nada.
 */
export function splitMetaWebhook(payload: unknown, bodyHash: string): WebhookEvent[] {
  const root = (payload ?? {}) as { object?: string; entry?: MetaEntry[] };
  if (root.object !== "whatsapp_business_account" || !Array.isArray(root.entry)) return [];
  const out: WebhookEvent[] = [];
  root.entry.forEach((entry, i) => {
    (entry.changes ?? []).forEach((change, j) => {
      const field = change.field ?? "unknown";
      const value = change.value ?? {};
      // entry.time (hora do evento na Meta) ordena desconexões e reconexões da conta.
      const wrap = () => ({ object: root.object, entry: [{ id: entry.id, ...(entry.time != null ? { time: entry.time } : {}), changes: [change] }] });
      const push = (kind: string, event: string) =>
        out.push({ delivery_id: `meta:${bodyHash}:${i}:${j}:${kind}`, event, payload: wrap() });

      if (field === "messages") {
        const hasMessages = Array.isArray(value["messages"]) && (value["messages"] as unknown[]).length > 0;
        const hasStatuses = Array.isArray(value["statuses"]) && (value["statuses"] as unknown[]).length > 0;
        if (hasMessages) push("m", "whatsapp.message");
        if (hasStatuses) push("s", "whatsapp.status");
        if (!hasMessages && !hasStatuses) push("o", "whatsapp.messages_other");
      } else if (field === "smb_message_echoes") {
        push("e", "whatsapp.message_echo");
      } else if (field === "account_update") {
        push("a", "whatsapp.account_update");
      } else {
        push("x", `whatsapp.${field}`);
      }
    });
  });
  return out;
}

/**
 * Contas do WhatsApp Business que o token alcança, lidas do /debug_token da Meta
 * (granular_scopes → target_ids). Sem target_ids, a Meta não restringiu por conta.
 */
export function wabaIdsFromDebugToken(json: unknown): { messaging: string[]; management: string[]; expiresAt: number | null; valid: boolean } {
  const d = ((json ?? {}) as { data?: { is_valid?: boolean; expires_at?: number; granular_scopes?: Array<{ scope?: string; target_ids?: string[] }> } }).data ?? {};
  const ids = (scope: string) => (d.granular_scopes ?? []).find((g) => g.scope === scope)?.target_ids ?? [];
  return {
    messaging: ids("whatsapp_business_messaging"),
    management: ids("whatsapp_business_management"),
    expiresAt: d.expires_at ? d.expires_at : null,
    valid: Boolean(d.is_valid),
  };
}
