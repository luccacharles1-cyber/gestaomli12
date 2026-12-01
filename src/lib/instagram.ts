// Instagram Direct (API do Instagram com Login do Instagram). Funções puras e portáveis (Web Crypto),
// usadas pelo webhook, pelas server functions e pelos testes. Nada aqui guarda ou devolve o token.

export const IG_GRAPH = "https://graph.instagram.com";
export const IG_DEFAULT_VERSION = "v23.0";
export const IG_SCOPES = [
  "instagram_business_basic",
  "instagram_business_manage_messages",
] as const;
/** A Meta só entrega detalhes das 20 mensagens mais recentes de cada conversa. */
export const IG_HISTORY_LIMIT = 20;
export const IG_WINDOW_MS = 24 * 60 * 60 * 1000;

export type IgEvent = {
  delivery_id: string;
  ig_user_id: string;
  kind: "message" | "echo" | "edit" | "other";
  /** IGSID do cliente (o outro lado da conversa). */
  igsid: string | null;
  mid: string | null;
  text: string | null;
  type: string;
  timestamp: string;
  raw: Record<string, unknown>;
};

const str = (v: unknown) =>
  typeof v === "string" && v ? v : typeof v === "number" ? String(v) : null;
const obj = (v: unknown) =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** Tipo exibido para anexos (imagem, vídeo, áudio, compartilhamento, story...). */
function attachmentType(message: Record<string, unknown>): string {
  const att = Array.isArray(message["attachments"]) ? obj(message["attachments"][0]) : null;
  const t = str(att?.["type"]);
  return t ? t.toLowerCase() : "text";
}

/**
 * Separa o corpo do webhook (object = "instagram") em eventos de mensagem. delivery_id = hash do corpo +
 * posição, para que um reenvio da Meta não seja processado duas vezes.
 */
export function parseInstagramWebhook(payload: unknown, bodyHash: string): IgEvent[] {
  const root = obj(payload);
  if (!root || root["object"] !== "instagram" || !Array.isArray(root["entry"])) return [];
  const out: IgEvent[] = [];
  root["entry"].forEach((entryRaw, e) => {
    const entry = obj(entryRaw);
    const account = str(entry?.["id"]);
    if (!entry || !account || !Array.isArray(entry["messaging"])) return;
    entry["messaging"].forEach((evRaw, i) => {
      const ev = obj(evRaw);
      if (!ev) return;
      const sender = str(obj(ev["sender"])?.["id"]);
      const recipient = str(obj(ev["recipient"])?.["id"]);
      const ts = Number(ev["timestamp"]);
      const timestamp = new Date(Number.isFinite(ts) && ts > 0 ? ts : Date.now()).toISOString();
      const base = {
        delivery_id: `${bodyHash}:${e}:${i}`,
        ig_user_id: account,
        timestamp,
        raw: ev,
      };
      const message = obj(ev["message"]);
      const edit = obj(ev["message_edit"]);
      if (message) {
        const echo = message["is_echo"] === true;
        out.push({
          ...base,
          kind: echo ? "echo" : "message",
          igsid: echo ? recipient : sender,
          mid: str(message["mid"]),
          text: str(message["text"]),
          type:
            str(message["text"]) && !Array.isArray(message["attachments"])
              ? "text"
              : attachmentType(message),
        });
      } else if (edit) {
        out.push({
          ...base,
          kind: "edit",
          igsid: sender,
          mid: str(edit["mid"]),
          text: str(edit["text"]),
          type: "text",
        });
      } else {
        out.push({ ...base, kind: "other", igsid: sender, mid: null, text: null, type: "other" });
      }
    });
  });
  return out;
}

export function igWindowOpen(lastInboundAt: string | null | undefined, now = Date.now()): boolean {
  return !!lastInboundAt && now - new Date(lastInboundAt).getTime() < IG_WINDOW_MS;
}

export type IgErrorInfo = { message: string; expired: boolean };

/** Traduz o erro da Meta para o vendedor. `expired`: a conexão precisa ser refeita. */
export function igErrorMessage(
  err: { code?: number; error_subcode?: number; message?: string } | null | undefined,
): IgErrorInfo {
  const code = Number(err?.code);
  const sub = Number(err?.error_subcode);
  const raw = (err?.message ?? "").toString();
  if (code === 190 || /access token|session has expired|validating access token/i.test(raw))
    return {
      message:
        "A conexão com o Instagram expirou ou foi revogada. O dono da loja precisa reconectar em Configurações → Integrações.",
      expired: true,
    };
  if (
    code === 10 ||
    sub === 2534022 ||
    /outside of allowed window|24 hours|messaging window/i.test(raw)
  )
    return {
      message:
        "Fora da janela de 24 horas: pelas regras da Meta, só é possível responder até 24 horas depois da última mensagem do cliente. Aguarde o cliente escrever de novo.",
      expired: false,
    };
  if (code === 200 || code === 3 || /permission/i.test(raw))
    return {
      message:
        "A Meta recusou o envio por falta de permissão do app (instagram_business_manage_messages). Confira o acesso do app no painel da Meta.",
      expired: false,
    };
  if (code === 551 || /not available|cannot message|user.*(unavailable|blocked)/i.test(raw))
    return {
      message:
        "Este cliente não pode receber mensagens agora (conta indisponível ou bloqueou a loja).",
      expired: false,
    };
  if (code === 100 && /text|length|bytes/i.test(raw))
    return {
      message: "Mensagem longa demais para o Instagram (limite de 1.000 caracteres).",
      expired: false,
    };
  if (code === 4 || code === 613 || code === 32)
    return {
      message: "Limite de envios da Meta atingido. Tente de novo em alguns minutos.",
      expired: false,
    };
  return {
    message: `A Meta recusou a mensagem${raw ? `: ${raw.slice(0, 200)}` : "."}`,
    expired: false,
  };
}

// ---- Vínculo da conexão (state do OAuth): assinado com o segredo do app, expira em 15 min ----

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const fromB64url = (s: string) =>
  Uint8Array.from(
    atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)),
    (c) => c.charCodeAt(0),
  );

async function hmac(secret: string, data: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

export type IgState = { s: string; u: string; n: string; e: number };

export async function signIgState(
  state: Omit<IgState, "e" | "n">,
  secret: string,
  now = Date.now(),
): Promise<string> {
  const full: IgState = { ...state, n: crypto.randomUUID(), e: now + 15 * 60_000 };
  const body = b64url(enc.encode(JSON.stringify(full)));
  return `${body}.${b64url(await hmac(secret, body))}`;
}

export async function verifyIgState(
  token: string | null | undefined,
  secret: string,
  now = Date.now(),
): Promise<IgState | null> {
  const [body, sig] = (token ?? "").split(".");
  if (!body || !sig) return null;
  const expected = b64url(await hmac(secret, body));
  if (expected.length !== sig.length) return null;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return null;
  try {
    const st = JSON.parse(new TextDecoder().decode(fromB64url(body))) as IgState;
    return typeof st.s === "string" &&
      typeof st.u === "string" &&
      typeof st.e === "number" &&
      st.e > now
      ? st
      : null;
  } catch {
    return null;
  }
}

export function igAuthorizeUrl(appId: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: IG_SCOPES.join(","),
    state,
    enable_fb_login: "0",
  });
  return `https://www.instagram.com/oauth/authorize?${q.toString()}`;
}
