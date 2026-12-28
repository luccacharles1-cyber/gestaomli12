// Tarefa agendada da Netlify: a cada minuto envia as notificações de vendas pendentes (Web Push). A fila (push_outbox)
// é preenchida pelo banco na confirmação da venda; aqui só se envia o que o banco liberar (push_claim confere permissão
// e validade). Função agendada não tem endereço público.
import { supabaseAdmin } from "../../src/integrations/supabase/client.server";
import { runSalePush, vapidConfig, webPushSender } from "../../src/lib/sale-push.server";

export default async function handler(): Promise<Response> {
  const cfg = vapidConfig();
  if (!cfg) {
    console.log("[sale-push] não configurado: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY e VAPID_SUBJECT");
    return Response.json({ ran: false, reason: "not_configured" });
  }
  try {
    const admin = supabaseAdmin as unknown as { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> };
    const result = await runSalePush({ rpc: (fn, args) => admin.rpc(fn, args), send: webPushSender(cfg) });
    if (result.claimed) console.log("[sale-push]", JSON.stringify(result));
    return Response.json({ ran: true, ...result });
  } catch (e) {
    console.error("[sale-push] falhou", e instanceof Error ? e.message : String(e));
    return Response.json({ ran: false, reason: "error" }, { status: 500 });
  }
}

export const config = { schedule: "* * * * *" };
