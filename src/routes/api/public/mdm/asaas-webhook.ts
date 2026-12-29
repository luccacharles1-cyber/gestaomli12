import { createFileRoute } from "@tanstack/react-router";
import { hashToken, tokenMatches } from "@/lib/asaas.server";
import { handleEvent, mdmAsaas, parseCheckoutEvent } from "@/lib/mdm-asaas.server";

const MAX_BODY = 256 * 1024;

/** Avisos do Asaas sobre os pacotes do MDM (conta da plataforma). O token (cabeçalho asaas-access-token) é conferido antes do corpo.
 *  O aviso só diz qual página conferir: valor e situação são lidos na API do Asaas, e cada aviso fica em mdm_asaas_events (sem o corpo): repetido não roda de novo, com erro volta a ser tentado. */
export const Route = createFileRoute("/api/public/mdm/asaas-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let a: ReturnType<typeof mdmAsaas> = null;
        try { a = mdmAsaas(process.env); } catch { /* chave inválida: tratada como não configurada */ }
        if (!a) return new Response("not configured", { status: 503 });
        if (!tokenMatches(request.headers.get("asaas-access-token"), hashToken(a.webhookToken))) return new Response("unauthorized", { status: 401 });
        if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return new Response("too large", { status: 413 });
        const raw = await request.text();
        if (raw.length > MAX_BODY) return new Response("too large", { status: 413 });
        let body: unknown;
        try { body = JSON.parse(raw); } catch { return new Response("invalid json", { status: 400 }); }
        const e = parseCheckoutEvent(body);
        if (!e) return Response.json({ result: "ignorado" });
        try {
          return Response.json({ result: await handleEvent(a, e) });
        } catch (err) {
          console.error("mdm asaas webhook", (err as Error).message);
          return new Response("unavailable", { status: 503 }); // o Asaas tenta de novo depois
        }
      },
    },
  },
});
