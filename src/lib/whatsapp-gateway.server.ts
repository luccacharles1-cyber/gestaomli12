import { DEFAULT_GRAPH_VERSION, resolveGraphPath, wabaIdsFromDebugToken, type GraphIds } from "./whatsapp-meta";

const MAX_MEDIA = 16 * 1024 * 1024;

function config() {
  const token = process.env["WHATSAPP_ACCESS_TOKEN"];
  if (!token) throw new Error("WhatsApp não configurado (WHATSAPP_ACCESS_TOKEN ausente)");
  const version = process.env["WHATSAPP_GRAPH_VERSION"] || DEFAULT_GRAPH_VERSION;
  return {
    token,
    base: `https://graph.facebook.com/${version}`,
    auth: { Authorization: `Bearer ${token}` },
    // Padrões opcionais; o número e a conta de cada loja vêm da conexão dela (whatsapp_connections).
    defaults: { phoneNumberId: process.env["WHATSAPP_PHONE_NUMBER_ID"] || undefined, businessAccountId: process.env["WHATSAPP_BUSINESS_ACCOUNT_ID"] || undefined },
  };
}

async function call(url: string, init: RequestInit, auth: Record<string, string>) {
  const headers = new Headers(init.headers);
  for (const [k, v] of Object.entries(auth)) headers.set(k, v);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  let json: unknown = null;
  try { json = JSON.parse(text); } catch { /* keep text */ }
  return { ok: res.ok, status: res.status, json: json as Record<string, any> | null, text };
}

/**
 * Chamada à WhatsApp Cloud API (Graph API da Meta) com o token do usuário de sistema.
 * `target` define o número/conta da loja; sem ele valem os padrões da configuração.
 */
export async function gw(path: string, init: RequestInit = {}, target: GraphIds = {}) {
  const c = config();
  const ids: GraphIds = {
    phoneNumberId: target.phoneNumberId ?? c.defaults.phoneNumberId,
    businessAccountId: target.businessAccountId ?? c.defaults.businessAccountId,
  };
  return call(`${c.base}${resolveGraphPath(path, ids)}`, init, c.auth);
}

export type AccessibleNumber = { id: string; display: string; name: string | null; wabaId: string; coexistence: boolean; platform: string | null };
export type TokenReport = {
  valid: boolean; expiresAt: number | null; wabaIds: string[]; canSend: string[];
  accounts: Array<{ wabaId: string; source: "token" | "configurada" | "consultada"; numbers: AccessibleNumber[]; appSubscribed: boolean | null; subscribedApps: string[]; error?: string }>;
};

/** IDs de conta configurados: WHATSAPP_BUSINESS_ACCOUNT_IDS (lista separada por vírgula) e o padrão. */
function configuredWabaIds(defaultWaba?: string): string[] {
  const list = (process.env["WHATSAPP_BUSINESS_ACCOUNT_IDS"] ?? "").split(",").map((x) => x.trim()).filter((x) => /^\d{5,25}$/.test(x));
  return [...new Set([...list, ...(defaultWaba ? [defaultWaba] : [])])];
}

/**
 * O que o token alcança: contas, números de cada conta e se este app recebe os eventos delas.
 * Além das contas que a Meta lista nas permissões do token, consulta DIRETAMENTE as contas
 * configuradas e as pedidas em `probe`, devolvendo o erro exato da Meta quando o acesso é negado.
 */
export async function inspectToken(probe: string[] = []): Promise<TokenReport> {
  const c = config();
  const dbg = await call(`${c.base}/debug_token?input_token=${encodeURIComponent(c.token)}`, {}, c.auth);
  const scopes = wabaIdsFromDebugToken(dbg.json);
  const appId = String(((dbg.json ?? {}) as any).data?.app_id ?? "");
  const fromToken = [...new Set([...scopes.management, ...scopes.messaging])];
  const configured = configuredWabaIds(c.defaults.businessAccountId);
  const probed = probe.filter((x) => /^\d{5,25}$/.test(x));
  const wabaIds = [...new Set([...fromToken, ...configured, ...probed])];
  const sourceOf = (id: string): "token" | "configurada" | "consultada" => fromToken.includes(id) ? "token" : configured.includes(id) ? "configurada" : "consultada";
  const accounts = await Promise.all(wabaIds.map(async (wabaId) => {
    const nums = await call(`${c.base}/${encodeURIComponent(wabaId)}/phone_numbers?fields=id,display_phone_number,verified_name,is_on_biz_app,platform_type`, {}, c.auth);
    const subs = await call(`${c.base}/${encodeURIComponent(wabaId)}/subscribed_apps`, {}, c.auth);
    const apps = ((subs.json?.["data"] ?? []) as any[]).map((a) => a?.whatsapp_business_api_data ?? a);
    return {
      wabaId,
      source: sourceOf(wabaId),
      numbers: ((nums.json?.["data"] ?? []) as any[]).map((n) => ({
        id: String(n.id), display: String(n.display_phone_number ?? n.id), name: n.verified_name ?? null, wabaId,
        coexistence: Boolean(n.is_on_biz_app), platform: n.platform_type ?? null,
      })),
      appSubscribed: subs.ok ? (appId ? apps.some((a) => String(a?.id) === appId) : null) : null,
      subscribedApps: apps.map((a) => String(a?.name ?? a?.id ?? "?")),
      ...(nums.ok ? {} : { error: metaError(nums) }),
    };
  }));
  return { valid: scopes.valid, expiresAt: scopes.expiresAt, wabaIds, canSend: scopes.messaging, accounts };
}

export function metaError(r: { status: number; json: Record<string, any> | null; text: string }) {
  const e = r.json?.["error"];
  return `[${r.status}] ${e?.error_user_msg ?? e?.message ?? r.text.slice(0, 300)}`;
}

/** Downloads an inbound media file (bounded stream) into the private bucket. Retry-safe. */
export async function storeInboundMedia(admin: any, m: { id: string; store_id: string; conversation_id: string; media_id: string }) {
  const meta = await gw(`/media/${encodeURIComponent(m.media_id)}`);
  if (!meta.ok || !meta.json?.["url"]) throw new Error(metaError(meta));
  if (Number(meta.json["file_size"] ?? 0) > MAX_MEDIA) throw new Error("Arquivo acima de 16 MB");
  // A URL de mídia da Meta exige o mesmo token Bearer.
  const res = await fetch(String(meta.json["url"]), { headers: config().auth });
  if (!res.ok || !res.body) throw new Error(`[${res.status}] download falhou`);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_MEDIA) { await reader.cancel(); throw new Error("Arquivo acima de 16 MB"); }
    chunks.push(value);
  }
  const mime = meta.json["mime_type"] ?? res.headers.get("content-type") ?? "application/octet-stream";
  const ext = String(mime).split("/")[1]?.split(";")[0] ?? "bin";
  const path = `${m.store_id}/${m.conversation_id}/${m.id}.${ext}`;
  const up = await admin.storage.from("whatsapp-media").upload(path, new Blob(chunks as BlobPart[], { type: mime }), { contentType: mime, upsert: true });
  if (up.error) throw up.error;
  const upd = await admin.from("messages").update({ media_path: path, media_mime: mime, media_error: null }).eq("id", m.id);
  if (upd.error) throw upd.error;
}

/** Bounded recovery: reprocess a few pending events (least-attempted first) and missing images. */
export async function recoverPending(admin: any) {
  const pend = await admin.from("whatsapp_webhook_events").select("delivery_id").is("processed_at", null).lt("attempts", 20)
    .order("attempts").order("received_at").limit(5);
  for (const e of pend.data ?? []) {
    const r = await admin.rpc("wa_process_event", { _delivery_id: e.delivery_id });
    if (r.error) await admin.from("whatsapp_webhook_events").update({ processing_error: r.error.message }).eq("delivery_id", e.delivery_id);
  }
  const media = await admin.from("messages").select("id,store_id,conversation_id,media_id").eq("direction", "in").eq("type", "image")
    .not("media_id", "is", null).is("media_path", null).order("created_at", { ascending: false }).limit(3);
  for (const m of media.data ?? []) {
    try { await storeInboundMedia(admin, m); }
    catch (err) { await admin.from("messages").update({ media_error: String((err as Error).message) }).eq("id", m.id); }
  }
}
