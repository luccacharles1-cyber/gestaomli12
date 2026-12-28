// Instagram Direct — SOMENTE SERVIDOR. Fala com a Meta (graph.instagram.com) usando o token guardado em
// instagram_credentials (lido só com service_role). Nunca devolve o token para o navegador.
import { IG_DEFAULT_VERSION, IG_GRAPH, IG_HISTORY_LIMIT, igErrorMessage } from "./instagram";
import { dbError } from "@/lib/public-error";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- cliente admin do Supabase (service role)
type Admin = any;
type MetaError = { code?: number; error_subcode?: number; message?: string };

export function igEnv() {
  const appId = process.env["INSTAGRAM_APP_ID"];
  const appSecret = process.env["INSTAGRAM_APP_SECRET"];
  const base = (
    process.env["INSTAGRAM_REDIRECT_BASE_URL"] ||
    process.env["VITE_PUBLIC_APP_URL"] ||
    ""
  ).replace(/\/+$/, "");
  return {
    appId,
    appSecret,
    verifyToken: process.env["INSTAGRAM_VERIFY_TOKEN"],
    version: process.env["INSTAGRAM_GRAPH_VERSION"] || IG_DEFAULT_VERSION,
    redirectUri: base ? `${base}/api/public/instagram/callback` : null,
    ready: Boolean(appId && appSecret && base),
  };
}

async function call<T>(
  url: string,
  init?: RequestInit,
): Promise<{ ok: true; data: T } | { ok: false; error: MetaError; status: number }> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
  } catch {
    return {
      ok: false,
      status: 0,
      error: { message: "Não foi possível falar com a Meta (rede ou tempo esgotado)." },
    };
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.ok && body && !body["error"]) return { ok: true, data: body as T };
  const err = (body?.["error"] ?? {}) as MetaError & { error_message?: string };
  return {
    ok: false,
    status: res.status,
    error: { ...err, message: err.message ?? err.error_message ?? `Erro ${res.status} na Meta.` },
  };
}

const graph = (path: string, version = igEnv().version) => `${IG_GRAPH}/${version}${path}`;

/** Código do login → token de longa duração (60 dias) + dados da conta profissional. */
export async function exchangeCode(code: string) {
  const env = igEnv();
  if (!env.appId || !env.appSecret || !env.redirectUri)
    throw new Error(
      "Instagram não configurado no servidor (INSTAGRAM_APP_ID, INSTAGRAM_APP_SECRET, INSTAGRAM_REDIRECT_BASE_URL).",
    );
  const form = new URLSearchParams({
    client_id: env.appId,
    client_secret: env.appSecret,
    grant_type: "authorization_code",
    redirect_uri: env.redirectUri,
    code,
  });
  const short = await call<{
    access_token?: string;
    user_id?: string | number;
    data?: Array<{ access_token: string; user_id: string | number }>;
  }>("https://api.instagram.com/oauth/access_token", { method: "POST", body: form });
  if (!short.ok) throw new Error(`A Meta recusou o login: ${short.error.message}`);
  const shortToken = short.data.access_token ?? short.data.data?.[0]?.access_token;
  if (!shortToken) throw new Error("A Meta não devolveu o token de acesso.");
  const long = await call<{ access_token: string; expires_in: number }>(
    `${IG_GRAPH}/access_token?${new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: env.appSecret, access_token: shortToken })}`,
  );
  if (!long.ok) throw new Error(`A Meta recusou o token de longa duração: ${long.error.message}`);
  const me = await call<{ id: string; user_id?: string; username?: string; name?: string }>(
    graph(
      `/me?${new URLSearchParams({ fields: "id,user_id,username,name", access_token: long.data.access_token })}`,
    ),
  );
  if (!me.ok) throw new Error(`Não foi possível ler a conta do Instagram: ${me.error.message}`);
  return {
    token: long.data.access_token,
    expiresAt: new Date(Date.now() + (long.data.expires_in || 60 * 86400) * 1000).toISOString(),
    igUserId: String(me.data.user_id ?? me.data.id),
    scopedId: String(me.data.id),
    username: me.data.username ?? null,
    name: me.data.name ?? null,
  };
}

/** Assina o webhook de mensagens desta conta para o app (necessário para receber DMs). */
export async function subscribeWebhooks(token: string) {
  const r = await call<{ success: boolean }>(
    graph(
      `/me/subscribed_apps?${new URLSearchParams({ subscribed_fields: "messages,message_edit", access_token: token })}`,
    ),
    { method: "POST" },
  );
  return r.ok ? null : (r.error.message ?? "Falha ao assinar os webhooks.");
}

/** Conexão + token da loja; renova o token quando faltam menos de 10 dias (a Meta exige ≥ 24 h de idade). */
export async function storeConnection(admin: Admin, storeId: string) {
  const c = await admin
    .from("instagram_connections")
    .select("*")
    .eq("store_id", storeId)
    .maybeSingle();
  if (!c.data || c.data.status === "desconectado")
    throw new Error(
      "Instagram não conectado nesta loja. O dono conecta em Configurações → Integrações.",
    );
  if (c.data.status === "expirado")
    throw new Error(
      c.data.status_reason ??
        "A conexão com o Instagram expirou. O dono precisa reconectar em Configurações → Integrações.",
    );
  const cred = await admin
    .from("instagram_credentials")
    .select("access_token, updated_at")
    .eq("store_id", storeId)
    .maybeSingle();
  if (!cred.data)
    throw new Error(
      "Credencial do Instagram ausente. O dono precisa reconectar em Configurações → Integrações.",
    );
  let token: string = cred.data.access_token;
  const exp = c.data.token_expires_at ? Date.parse(c.data.token_expires_at) : 0;
  if (
    exp &&
    exp - Date.now() < 10 * 86400_000 &&
    Date.now() - Date.parse(cred.data.updated_at) > 86400_000
  ) {
    const r = await call<{ access_token: string; expires_in: number }>(
      `${IG_GRAPH}/refresh_access_token?${new URLSearchParams({ grant_type: "ig_refresh_token", access_token: token })}`,
    );
    if (r.ok) {
      token = r.data.access_token;
      await admin
        .from("instagram_credentials")
        .update({ access_token: token, updated_at: new Date().toISOString() })
        .eq("store_id", storeId);
      await admin
        .from("instagram_connections")
        .update({
          token_expires_at: new Date(Date.now() + r.data.expires_in * 1000).toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("store_id", storeId);
    }
  }
  return { connection: c.data, token };
}

export async function markExpired(admin: Admin, storeId: string, reason: string) {
  await admin
    .from("instagram_connections")
    .update({ status: "expirado", status_reason: reason, updated_at: new Date().toISOString() })
    .eq("store_id", storeId);
}

/** Envia texto. Devolve o mid da Meta ou o erro traduzido. */
export async function sendText(igUserId: string, token: string, igsid: string, text: string) {
  const r = await call<{ recipient_id: string; message_id: string }>(
    graph(`/${encodeURIComponent(igUserId)}/messages`),
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ recipient: { id: igsid }, message: { text } }),
    },
  );
  return r.ok
    ? { ok: true as const, mid: r.data.message_id }
    : { ok: false as const, ...igErrorMessage(r.error) };
}

/** Nome e @ do cliente (a Meta só libera depois que o cliente escreveu para a loja). */
export async function fetchProfile(
  igsid: string,
  token: string,
): Promise<{ name: string | null; username: string | null }> {
  const r = await call<{ name?: string; username?: string }>(
    graph(
      `/${encodeURIComponent(igsid)}?${new URLSearchParams({ fields: "name,username", access_token: token })}`,
    ),
  );
  return r.ok
    ? { name: r.data.name ?? null, username: r.data.username ?? null }
    : { name: null, username: null };
}

export type StoreMessage = {
  storeId: string;
  igsid: string;
  direction: "in" | "out";
  mid: string;
  body: string | null;
  type: string;
  sentAt: string | null;
  name?: string | null;
  username?: string | null;
  sentBy?: string | null;
  clientToken?: string | null;
  countUnread?: boolean;
};
export async function storeMessage(admin: Admin, m: StoreMessage) {
  const r = await admin.rpc("ig_store_message", {
    _store: m.storeId,
    _igsid: m.igsid,
    _direction: m.direction,
    _mid: m.mid,
    _body: m.body,
    _type: m.type,
    _sent_at: m.sentAt,
    _name: m.name ?? null,
    _username: m.username ?? null,
    _sent_by: m.sentBy ?? null,
    _client_token: m.clientToken ?? null,
    _count_unread: m.countUnread ?? true,
  });
  if (r.error) throw dbError("instagram", r.error);
  return r.data as string;
}

/**
 * Histórico na conexão: as conversas mais recentes e, de cada uma, as 20 últimas mensagens (limite da Meta).
 * Não conta como não lidas. Devolve quantas conversas e mensagens entraram.
 */
export async function importHistory(
  admin: Admin,
  storeId: string,
  igUserId: string,
  token: string,
  maxConversations = 25,
) {
  const list = await call<{ data: Array<{ id: string }> }>(
    graph(
      `/me/conversations?${new URLSearchParams({ platform: "instagram", fields: "id,updated_time", limit: String(maxConversations), access_token: token })}`,
    ),
  );
  if (!list.ok)
    return {
      conversations: 0,
      messages: 0,
      error: list.error.message ?? "Falha ao ler as conversas.",
    };
  let conversations = 0;
  let messages = 0;
  for (const conv of list.data.data ?? []) {
    const detail = await call<{
      messages?: {
        data: Array<{
          id: string;
          created_time: string;
          message?: string;
          from?: { id: string; username?: string };
          to?: { data: Array<{ id: string; username?: string }> };
        }>;
      };
    }>(
      graph(
        `/${encodeURIComponent(conv.id)}?${new URLSearchParams({ fields: `messages.limit(${IG_HISTORY_LIMIT}){id,created_time,message,from,to}`, access_token: token })}`,
      ),
    );
    if (!detail.ok) continue;
    let counted = false;
    for (const msg of detail.data.messages?.data ?? []) {
      const fromBiz = msg.from?.id === igUserId;
      const other = fromBiz ? msg.to?.data?.[0] : msg.from;
      if (!other?.id) continue;
      await storeMessage(admin, {
        storeId,
        igsid: other.id,
        direction: fromBiz ? "out" : "in",
        mid: msg.id,
        body: msg.message ?? null,
        type: msg.message ? "text" : "attachment",
        sentAt: msg.created_time,
        username: other.username ?? null,
        countUnread: false,
      });
      messages++;
      counted = true;
    }
    if (counted) conversations++;
  }
  return { conversations, messages, error: null as string | null };
}
