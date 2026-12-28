import { createFileRoute } from "@tanstack/react-router";
import { asaasClient, confirmWithPayment, decrypt, needsProof, parseAsaasEvent, tokenMatches, type AsaasEnv } from "@/lib/asaas.server";

const MAX_BODY = 256 * 1024;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Avisos de pagamento do Asaas, um endereço por loja. O token (cabeçalho asaas-access-token) é conferido antes de ler o corpo;
 *  a baixa é feita por asaas_payment_apply, que ignora repetidos. */
export const Route = createFileRoute("/api/public/asaas/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const store = new URL(request.url).searchParams.get("loja") ?? "";
        if (!UUID.test(store)) return new Response("not found", { status: 404 });
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const db = supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
        const cred = await db.from("asaas_credentials").select("webhook_token_hash, api_key_enc, asaas_connections(environment)").eq("store_id", store).maybeSingle();
        if (cred.error) return new Response("unavailable", { status: 503 });
        if (!cred.data || !tokenMatches(request.headers.get("asaas-access-token"), cred.data.webhook_token_hash)) return new Response("unauthorized", { status: 401 });
        const raw = await request.text();
        if (raw.length > MAX_BODY) return new Response("too large", { status: 413 });
        let body: unknown;
        try { body = JSON.parse(raw); } catch { return new Response("invalid json", { status: 400 }); }
        const parsed = parseAsaasEvent(body);
        if (!parsed) return Response.json({ result: "ignorado" });
        let e = parsed;
        // Aviso que mexe em dinheiro: confirma no Asaas, com a chave da loja, antes de lançar qualquer coisa.
        if (needsProof(parsed.type)) {
          const env = (cred.data.asaas_connections as { environment?: AsaasEnv } | null)?.environment;
          if (!env) return new Response("unavailable", { status: 503 });
          let payment: unknown;
          try {
            payment = await asaasClient(env, decrypt(cred.data.api_key_enc, store))("GET", `/payments/${encodeURIComponent(parsed.paymentId)}`);
          } catch {
            return new Response("unavailable", { status: 503 }); // o Asaas tenta de novo depois
          }
          const confirmed = confirmWithPayment(parsed, payment);
          if (!confirmed) { console.warn("asaas webhook: aviso não confirmado pela API", parsed.type); return Response.json({ result: "nao_confirmado" }); }
          e = confirmed;
        }
        // Cobrança criada no Asaas cuja resposta se perdeu: liga pelo id que enviamos, para o pagamento não ser ignorado.
        if (e.reference) {
          const l = await db.from("asaas_charges").update({ asaas_payment_id: e.paymentId, status: "pendente" }).eq("id", e.reference).eq("store_id", store).is("asaas_payment_id", null).eq("status", "criando");
          if (l.error) return new Response("processing failed", { status: 500 });
        }
        const r = await db.rpc("asaas_payment_apply", { _store_id: store, _event_id: e.id, _type: e.type, _payment_id: e.paymentId, _value: e.value, _net: e.net, _billing: e.billing, _paid_on: e.paidOn, _credit_on: e.creditOn });
        if (r.error) { console.error("asaas webhook", r.error.message); return new Response("processing failed", { status: 500 }); }
        return Response.json({ result: r.data });
      },
    },
  },
});
