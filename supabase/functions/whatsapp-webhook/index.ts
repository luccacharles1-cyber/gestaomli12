// Webhook do WhatsApp (Meta Cloud API) rodando no Supabase, sem depender do Netlify.
// Mesma lógica de src/routes/api/public/whatsapp/webhook.ts: confere a assinatura,
// grava cada entry/change em whatsapp_webhook_events (idempotente por delivery_id)
// e só então processa com wa_process_event.
// Segredos (Supabase → Edge Functions → Secrets): WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN.
import { createClient } from "npm:@supabase/supabase-js@2";

const MAX_BODY = 4 * 1024 * 1024;
const encoder = new TextEncoder();

const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256Hex = async (s: string) => toHex(await crypto.subtle.digest("SHA-256", encoder.encode(s)));

async function verifyMetaSignature(raw: string, header: string | null, secret: string): Promise<boolean> {
  const m = header ? /^sha256=([0-9a-f]{64})$/i.exec(header.trim()) : null;
  if (!m) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(raw)));
  const got = (m[1] ?? "").toLowerCase();
  if (expected.length !== got.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

type MetaChange = { field?: string; value?: Record<string, unknown> };
type MetaEntry = { id?: string; time?: number | string; changes?: MetaChange[] };
type WebhookEvent = { delivery_id: string; event: string; payload: unknown };

function splitMetaWebhook(payload: unknown, bodyHash: string): WebhookEvent[] {
  const root = (payload ?? {}) as { object?: string; entry?: MetaEntry[] };
  if (root.object !== "whatsapp_business_account" || !Array.isArray(root.entry)) return [];
  const out: WebhookEvent[] = [];
  root.entry.forEach((entry, i) => {
    (entry.changes ?? []).forEach((change, j) => {
      const field = change.field ?? "unknown";
      const value = change.value ?? {};
      const wrap = () => ({ object: root.object, entry: [{ id: entry.id, ...(entry.time != null ? { time: entry.time } : {}), changes: [change] }] });
      const push = (kind: string, event: string) =>
        out.push({ delivery_id: `meta:${bodyHash}:${i}:${j}:${kind}`, event, payload: wrap() });
      if (field === "messages") {
        const hasMessages = Array.isArray(value["messages"]) && (value["messages"] as unknown[]).length > 0;
        const hasStatuses = Array.isArray(value["statuses"]) && (value["statuses"] as unknown[]).length > 0;
        if (hasMessages) push("m", "whatsapp.message");
        if (hasStatuses) push("s", "whatsapp.status");
        if (!hasMessages && !hasStatuses) push("o", "whatsapp.messages_other");
      } else if (field === "smb_message_echoes") push("e", "whatsapp.message_echo");
      else if (field === "account_update") push("a", "whatsapp.account_update");
      else push("x", `whatsapp.${field}`);
    });
  });
  return out;
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const verify = Deno.env.get("WHATSAPP_VERIFY_TOKEN");
    const ok = verify && url.searchParams.get("hub.mode") === "subscribe" &&
      url.searchParams.get("hub.verify_token") === verify && url.searchParams.get("hub.challenge");
    return ok ? new Response(url.searchParams.get("hub.challenge")!) : new Response("forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });

  const secret = Deno.env.get("WHATSAPP_APP_SECRET");
  if (!secret) return new Response("not configured", { status: 503 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return new Response("too large", { status: 413 });
  const raw = await req.text();
  if (raw.length > MAX_BODY) return new Response("too large", { status: 413 });
  if (!(await verifyMetaSignature(raw, req.headers.get("X-Hub-Signature-256"), secret))) {
    return new Response("invalid signature", { status: 401 });
  }
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return new Response("invalid json", { status: 400 }); }

  const events = splitMetaWebhook(payload, await sha256Hex(raw));
  if (events.length === 0) return new Response("ok");

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const ins = await admin.from("whatsapp_webhook_events").upsert(events, { onConflict: "delivery_id", ignoreDuplicates: true });
  if (ins.error) { console.error("wa inbox", ins.error); return new Response("store failed", { status: 500 }); }

  let failed = false;
  for (const e of events) {
    const r = await admin.rpc("wa_process_event", { _delivery_id: e.delivery_id });
    if (r.error) {
      failed = true;
      await admin.from("whatsapp_webhook_events").update({ processing_error: r.error.message }).eq("delivery_id", e.delivery_id);
      console.error("wa process", r.error);
    }
  }
  return failed ? new Response("processing failed", { status: 500 }) : new Response("ok");
});
