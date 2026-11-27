import { createFileRoute } from "@tanstack/react-router";
import { sha256Hex, splitMetaWebhook, verificationChallenge, verifyMetaSignature } from "@/lib/whatsapp-meta";

const MAX_BODY = 4 * 1024 * 1024;

export const Route = createFileRoute("/api/public/whatsapp/webhook")({
  server: {
    handlers: {
      // Verificação feita pela Meta ao cadastrar a URL do webhook no app.
      GET: async ({ request }) => {
        const challenge = verificationChallenge(new URL(request.url), process.env["WHATSAPP_VERIFY_TOKEN"]);
        return challenge ? new Response(challenge, { status: 200 }) : new Response("forbidden", { status: 403 });
      },
      POST: async ({ request }) => {
        const secret = process.env["WHATSAPP_APP_SECRET"];
        if (!secret) return new Response("not configured", { status: 503 });
        if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return new Response("too large", { status: 413 });
        const raw = await request.text();
        if (raw.length > MAX_BODY) return new Response("too large", { status: 413 });
        if (!(await verifyMetaSignature(raw, request.headers.get("X-Hub-Signature-256"), secret))) {
          return new Response("invalid signature", { status: 401 });
        }
        let payload: unknown;
        try { payload = JSON.parse(raw); } catch { return new Response("invalid json", { status: 400 }); }

        const events = splitMetaWebhook(payload, await sha256Hex(raw));
        if (events.length === 0) return new Response("ok");

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const admin = supabaseAdmin as any;
        // Grava tudo primeiro (idempotente por delivery_id); só então processa.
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
        if (failed) return new Response("processing failed", { status: 500 });
        const { recoverPending } = await import("@/lib/whatsapp-gateway.server");
        try { await recoverPending(admin); } catch (e) { console.error("wa recovery", e); }
        return new Response("ok");
      },
    },
  },
});
