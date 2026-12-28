import { createFileRoute } from "@tanstack/react-router";
import { createHash } from "node:crypto";

const MAX_BODY = 512 * 1024;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Avisos do provedor fiscal, um endereço por loja (?loja=<id>). Autenticidade conferida pelo adaptador do provedor da
 * loja (conforme a documentação dele), com o segredo cifrado da loja; sem provedor integrado com webhook → 503.
 * Evento repetido é ignorado (event_key) e evento fora de ordem não faz o status regredir (fiscal_document_apply).
 */
export const Route = createFileRoute("/api/public/fiscal/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const store = new URL(request.url).searchParams.get("loja") ?? "";
        if (!UUID.test(store)) return new Response("not found", { status: 404 });
        const [st, prov, svc] = await Promise.all([
          import("@/lib/fiscal-store.server"),
          import("@/lib/fiscal-provider.server"),
          import("@/lib/fiscal-service.server"),
        ]);
        const db = await st.admin();
        const settings = await db
          .from("fiscal_settings")
          .select("provider,environment")
          .eq("store_id", store)
          .maybeSingle();
        if (settings.error) return new Response("unavailable", { status: 503 });
        const provider = prov.fiscalProvider(settings.data?.provider);
        if (!provider?.webhook) return new Response("unavailable", { status: 503 });
        const raw = await request.text();
        if (raw.length > MAX_BODY) return new Response("too large", { status: 413 });
        let secret: string | null = null;
        let cred;
        try {
          const c = await db
            .from("fiscal_credentials")
            .select("webhook_secret_enc")
            .eq("store_id", store)
            .eq("environment", settings.data!.environment)
            .maybeSingle();
          secret = c.data?.webhook_secret_enc
            ? st.openFiscal(c.data.webhook_secret_enc, store, settings.data!.environment)
            : null;
          cred = await st.providerCredentials(db, store, settings.data!.environment);
        } catch {
          return new Response("unavailable", { status: 503 });
        }
        if (!provider.webhook.verify(request.headers, raw, secret))
          return new Response("unauthorized", { status: 401 });
        let events;
        try {
          events = provider.webhook.parse(raw);
        } catch {
          return new Response("invalid body", { status: 400 });
        }
        const bodyHash = createHash("sha256").update(raw).digest("hex");
        const ctx = { repo: st.fiscalRepo(db), provider, cred };
        const results: string[] = [];
        for (const [i, e] of events.entries()) {
          if (!UUID.test(e.ref)) {
            results.push("ignorado");
            continue;
          }
          const doc = await db
            .from("fiscal_documents")
            .select(
              "id,store_id,sale_id,status,environment,provider,snapshot,attempts,next_check_at,last_checked_at,authorized_at,cancel_status,xml_path,danfe_path",
            )
            .eq("id", e.ref)
            .eq("store_id", store)
            .eq("provider", provider.id)
            .maybeSingle();
          if (!doc.data) {
            results.push("desconhecido");
            continue;
          }
          try {
            results.push(
              await svc.applyWebhookEvent(
                ctx,
                doc.data,
                e.outcome,
                e.eventId ? `wh:${e.eventId}` : `wh:${bodyHash}:${i}`,
              ),
            );
          } catch (err) {
            console.error("[fiscal] webhook", err instanceof Error ? err.message : err);
            return new Response("unavailable", { status: 503 }); // o provedor tenta de novo
          }
        }
        return Response.json({ results });
      },
    },
  },
});
