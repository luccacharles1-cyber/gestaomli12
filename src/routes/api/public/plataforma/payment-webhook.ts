import { createFileRoute } from "@tanstack/react-router";
import { verifySignature } from "@/lib/mdm-provider.server";
import { parsePlatformEvent, platformPaymentConfig } from "@/lib/platform-billing.server";

const MAX_BODY = 64 * 1024;

/** Pagamentos das mensalidades do Gestão. Só eventos assinados; platform_payment_apply ignora repetidos, confere a loja e a
 *  assinatura e, no primeiro pagamento elegível de uma loja indicada, concede a recompensa. */
export const Route = createFileRoute("/api/public/plataforma/payment-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const cfg = platformPaymentConfig(process.env);
        if (!cfg) return new Response("not configured", { status: 503 });
        if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return new Response("too large", { status: 413 });
        const raw = await request.text();
        if (raw.length > MAX_BODY) return new Response("too large", { status: 413 });
        if (!(await verifySignature(raw, request.headers.get("X-MLI-Signature"), cfg.secret))) return new Response("invalid signature", { status: 401 });
        let body: unknown;
        try { body = JSON.parse(raw); } catch { return new Response("invalid json", { status: 400 }); }
        const event = parsePlatformEvent(body);
        if (!event) return new Response("invalid event", { status: 400 });
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const r = await (supabaseAdmin as any).rpc("platform_payment_apply", { _provider: cfg.provider, _event: event }); // eslint-disable-line @typescript-eslint/no-explicit-any
        if (r.error) { console.error("platform payment", r.error.code, r.error.message); return new Response("processing failed", { status: 500 }); }
        return Response.json({ result: r.data });
      },
    },
  },
});
