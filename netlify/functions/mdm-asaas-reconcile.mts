// Tarefa agendada da Netlify: a cada 10 minutos, confere no Asaas os pagamentos dos pacotes do MDM cujo aviso falhou ou se
// perdeu e tenta de novo as ativações pendentes. Só lê o Asaas: não cria cobrança nem envia comando a aparelhos.
import { mdmAsaas, reconcile } from "../../src/lib/mdm-asaas.server";

export default async function handler(): Promise<Response> {
  try {
    const a = mdmAsaas(process.env);
    if (!a) return Response.json({ ran: false, reason: "not_configured", missing: ["MDM_ASAAS_API_KEY"] });
    const result = await reconcile(a);
    if (result.events || result.checkouts || result.errors || result.activated) console.log("[mdm-asaas]", JSON.stringify(result));
    return Response.json({ ran: true, ...result });
  } catch (e) {
    console.error("[mdm-asaas] falhou", e instanceof Error ? e.message : String(e));
    return Response.json({ ran: false, reason: "error" }, { status: 500 });
  }
}

export const config = { schedule: "*/10 * * * *" };
