// Alerta de lead sem resposta humana (Pushcut) — funções puras, testáveis sem rede nem banco.

export const LEAD_ALERT_TITLE = "Lead aguardando resposta";

/** Loja cujos leads vão para o Pushcut: a informada para o alerta, senão a loja da integração do Mercado Phone. */
export function leadAlertStoreId(env: Record<string, string | undefined>): string | null {
  const v = (env["PUSHCUT_LEAD_ALERT_STORE_ID"] || env["MERCADO_PHONE_STORE_ID"] || "").trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : null;
}

/** Endereço do site publicado: VITE_PUBLIC_APP_URL, senão o URL principal que a Netlify informa às funções. */
export function appBaseUrl(env: Record<string, string | undefined>): string | null {
  const v = (env["VITE_PUBLIC_APP_URL"] || env["URL"] || "").trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(v) ? v : null;
}

/** Link da conversa no CRM. Sem login, /auth guarda este destino; a loja é trocada se o usuário for membro dela. */
export function conversationLink(base: string, storeId: string, conversationId: string): string {
  const qs = new URLSearchParams({ conversa: conversationId, loja: storeId });
  return `${base.replace(/\/+$/, "")}/app/atendimento?${qs.toString()}`;
}

export function formatWait(minutes: number): string {
  const m = Math.max(0, Math.floor(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

/**
 * Número do WhatsApp para leitura: "+55 (11) 99876-5432". A Meta entrega celulares brasileiros sem o
 * nono dígito (55 + DDD + 8); como todo celular no Brasil começa com 9 (8 dígitos iniciados em 6–9),
 * o 9 é recolocado. Fixos (2–5) ficam com 8 dígitos. Números de outros países: "+" e os dígitos.
 */
export function formatWhatsAppPhone(phone: string | null | undefined): string {
  let d = (phone ?? "").replace(/\D/g, "");
  if (!d) return "Número desconhecido";
  // Sem DDI só quando é claramente brasileiro: DDD + celular (9 + 8) ou DDD + fixo (2–5 + 7).
  if ((d.length === 11 && d[2] === "9") || (d.length === 10 && /[2-5]/.test(d[2] ?? ""))) d = `55${d}`;
  if (d.startsWith("55") && (d.length === 12 || d.length === 13)) {
    const ddd = d.slice(2, 4);
    let local = d.slice(4);
    if (local.length === 8 && /^[6-9]/.test(local)) local = `9${local}`;
    return `+55 (${ddd}) ${local.slice(0, -4)}-${local.slice(-4)}`;
  }
  return `+${d}`;
}

/** Quem está esperando: o nome cadastrado do cliente; sem nome, o número do WhatsApp formatado. */
export function leadDisplayName(clientName: string | null | undefined, phone: string | null | undefined): string {
  const name = (clientName ?? "").trim();
  return name || formatWhatsAppPhone(phone);
}

export type PushcutNotification = {
  title: string;
  text: string;
  defaultAction: { url: string };
  isTimeSensitive: boolean;
  threadId: string;
};

/** Corpo do webhook de notificação do Pushcut: ao tocar, abre `defaultAction.url`. */
export function pushcutPayload(a: { clientName: string | null; phone: string | null; waitingSince: string | Date; now: Date; url: string; conversationId: string }): PushcutNotification {
  const minutes = (a.now.getTime() - new Date(a.waitingSince).getTime()) / 60_000;
  const name = leadDisplayName(a.clientName, a.phone);
  return {
    title: LEAD_ALERT_TITLE,
    text: `${name} está esperando resposta há ${formatWait(minutes)}.`,
    defaultAction: { url: a.url },
    isTimeSensitive: true,
    threadId: `lead-${a.conversationId}`,
  };
}
