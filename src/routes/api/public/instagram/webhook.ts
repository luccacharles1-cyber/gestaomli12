import { createFileRoute } from "@tanstack/react-router";
import { sha256Hex, verificationChallenge, verifyMetaSignature } from "@/lib/whatsapp-meta";
import { parseInstagramWebhook } from "@/lib/instagram";

const MAX_BODY = 4 * 1024 * 1024;

/** Segredos aceitos na assinatura: o do produto Instagram e, se o app for o mesmo, o App Secret da Meta. */
function secrets(): string[] {
  return [
    process.env["INSTAGRAM_APP_SECRET"],
    process.env["META_APP_SECRET"],
    process.env["WHATSAPP_APP_SECRET"],
  ].filter((s): s is string => !!s);
}

export const Route = createFileRoute("/api/public/instagram/webhook")({
  server: {
    handlers: {
      // Verificação da URL do webhook no painel da Meta (hub.mode / hub.verify_token / hub.challenge).
      GET: async ({ request }) => {
        const challenge = verificationChallenge(
          new URL(request.url),
          process.env["INSTAGRAM_VERIFY_TOKEN"],
        );
        return challenge
          ? new Response(challenge, { status: 200 })
          : new Response("forbidden", { status: 403 });
      },
      POST: async ({ request }) => {
        const keys = secrets();
        if (!keys.length) return new Response("not configured", { status: 503 });
        if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY)
          return new Response("too large", { status: 413 });
        const raw = await request.text();
        if (raw.length > MAX_BODY) return new Response("too large", { status: 413 });
        const sig = request.headers.get("X-Hub-Signature-256");
        let valid = false;
        for (const k of keys)
          if (await verifyMetaSignature(raw, sig, k)) {
            valid = true;
            break;
          }
        if (!valid) return new Response("invalid signature", { status: 401 });
        let payload: unknown;
        try {
          payload = JSON.parse(raw);
        } catch {
          return new Response("invalid json", { status: 400 });
        }

        const events = parseInstagramWebhook(payload, await sha256Hex(raw));
        if (!events.length) return new Response("ok");
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { processInstagramEvents } = await import("@/lib/instagram-inbox.server");
        const failed = await processInstagramEvents(supabaseAdmin, events);
        return failed ? new Response("processing failed", { status: 500 }) : new Response("ok");
      },
    },
  },
});
