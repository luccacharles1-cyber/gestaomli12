import { createFileRoute } from "@tanstack/react-router";
import { parseEvent, paymentConfig, verifySignature } from "@/lib/mdm-provider.server";

const MAX_BODY = 256 * 1024;

/**
 * Webhook de pagamento do MDM. Só aceita eventos assinados (HMAC do corpo com MDM_PAYMENT_WEBHOOK_SECRET).
 * Idempotente e tolerante a fora de ordem em mdm_payment_apply; pagamento confirmado leva a
 * "aguardando ativação" — nunca ativa o serviço. Sem configuração: 503 (nada é gravado).
 */
export const Route = createFileRoute("/api/public/mdm/payment-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const cfg = paymentConfig(process.env);
        if (!cfg.webhookReady || !cfg.provider || !cfg.secret) return new Response("not configured", { status: 503 });
        if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return new Response("too large", { status: 413 });
        const raw = await request.text();
        if (raw.length > MAX_BODY) return new Response("too large", { status: 413 });
        if (!(await verifySignature(raw, request.headers.get("X-MLI-Signature"), cfg.secret))) return new Response("invalid signature", { status: 401 });
        let body: unknown;
        try { body = JSON.parse(raw); } catch { return new Response("invalid json", { status: 400 }); }
        const event = parseEvent(body);
        if (!event) return new Response("invalid event", { status: 400 });
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const admin = supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
        const r = await admin.rpc("mdm_payment_apply", { _provider: cfg.provider, _event: event });
        if (r.error) { console.error("mdm payment", r.error.message); return new Response("processing failed", { status: 500 }); }
        return Response.json({ result: r.data });
      },
    },
  },
});
