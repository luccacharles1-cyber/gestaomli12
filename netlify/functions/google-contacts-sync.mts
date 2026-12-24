// Tarefa agendada da Netlify: a cada 2 minutos, salva no Google Contatos de cada loja quem chamou no
// WhatsApp (fila google_contact_sync, preenchida pelo banco quando a mensagem chega). Separada do
// webhook: se o Google estiver fora do ar, as mensagens continuam chegando ao CRM e a fila espera.
import { supabaseAdmin } from "../../src/integrations/supabase/client.server";
import { runGoogleContactsSyncWithAdmin } from "../../src/lib/google-contacts.server";

export default async function handler(): Promise<Response> {
  if (!process.env["GOOGLE_CLIENT_ID"] || !process.env["GOOGLE_CLIENT_SECRET"]) {
    return Response.json({ ran: false, reason: "not_configured", missing: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] });
  }
  try {
    const result = await runGoogleContactsSyncWithAdmin(supabaseAdmin, process.env);
    if (result.claimed) console.log("[google-contacts]", JSON.stringify(result));
    return Response.json({ ran: true, ...result });
  } catch (e) {
    console.error("[google-contacts] falhou", e instanceof Error ? e.message : String(e));
    return Response.json({ ran: false, reason: "error" }, { status: 500 });
  }
}

export const config = { schedule: "*/2 * * * *" };
