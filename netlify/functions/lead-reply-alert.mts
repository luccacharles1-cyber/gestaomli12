// Tarefa agendada da Netlify: a cada minuto, avisa no iPhone (Pushcut) as conversas do WhatsApp em que
// o cliente espera há 10 minutos ou mais sem resposta humana — mesmo com o CRM fechado. Um alerta por
// período sem resposta (garantido no banco por lead_alert_claim). Função agendada não tem endereço
// público: a Netlify só a executa pelo agendamento (ou pelo botão "Run now" do painel).
import { supabaseAdmin } from "../../src/integrations/supabase/client.server";
import { appBaseUrl, leadAlertStoreId } from "../../src/lib/lead-alert";
import { runLeadAlerts } from "../../src/lib/lead-alert-run.server";

export default async function handler(): Promise<Response> {
  const webhookUrl = process.env["PUSHCUT_LEAD_ALERT_WEBHOOK_URL"]?.trim();
  const storeId = leadAlertStoreId(process.env);
  const appUrl = appBaseUrl(process.env);
  if (!webhookUrl || !storeId || !appUrl) {
    const missing = [!webhookUrl && "PUSHCUT_LEAD_ALERT_WEBHOOK_URL", !storeId && "PUSHCUT_LEAD_ALERT_STORE_ID/MERCADO_PHONE_STORE_ID", !appUrl && "VITE_PUBLIC_APP_URL"].filter(Boolean);
    console.log("[lead-alert] não configurado:", missing.join(", "));
    return Response.json({ ran: false, reason: "not_configured", missing });
  }
  try {
    const admin = supabaseAdmin as unknown as { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> };
    const result = await runLeadAlerts({ rpc: (fn, args) => admin.rpc(fn, args), fetch, webhookUrl, storeId, appUrl });
    if (result.claimed) console.log("[lead-alert]", JSON.stringify(result));
    return Response.json({ ran: true, ...result });
  } catch (e) {
    console.error("[lead-alert] falhou", e instanceof Error ? e.message : String(e));
    return Response.json({ ran: false, reason: "error" }, { status: 500 });
  }
}

export const config = { schedule: "* * * * *" };
