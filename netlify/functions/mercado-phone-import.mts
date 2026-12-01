// Tarefa agendada da Netlify: traz as vendas novas do PDV do Mercado Phone para o Gestão MLI a cada 3 minutos,
// mesmo com o sistema fechado. Mesma rodada da tela de Vendas (runMercadoPhoneImport): idempotente e limitada
// pelo banco a uma execução a cada 2 minutos por loja. As vendas entram em nome do dono da loja ligada à chave.
// Função agendada não tem endereço público: a Netlify só a executa pelo agendamento (ou pelo painel).
import { supabaseAdmin } from "../../src/integrations/supabase/client.server";
import { runMercadoPhoneImport } from "../../src/lib/mercado-phone-import-run.server";

export default async function handler(): Promise<Response> {
  const storeId = process.env["MERCADO_PHONE_STORE_ID"];
  if (!storeId || !process.env["MERCADO_PHONE_API_KEY"]) {
    console.log(
      "[mercado-phone-import] integração não configurada (MERCADO_PHONE_STORE_ID / MERCADO_PHONE_API_KEY)",
    );
    return Response.json({ ran: false, reason: "not_configured" });
  }
  const owner = await supabaseAdmin
    .from("store_members")
    .select("user_id")
    .eq("store_id", storeId)
    .eq("role", "owner")
    .order("created_at")
    .limit(1)
    .maybeSingle();
  if (owner.error || !owner.data) {
    console.error("[mercado-phone-import] dono da loja não encontrado", owner.error?.message ?? "");
    return Response.json({ ran: false, reason: "no_owner" }, { status: 500 });
  }
  try {
    const result = await runMercadoPhoneImport({
      admin: supabaseAdmin,
      storeId,
      actorId: owner.data.user_id,
      unitId: process.env["MERCADO_PHONE_UNIT_ID"] || undefined,
      minInterval: "2 minutes",
    });
    console.log("[mercado-phone-import]", JSON.stringify(result));
    return Response.json(result);
  } catch (e) {
    console.error("[mercado-phone-import] falhou", e instanceof Error ? e.message : String(e));
    return Response.json({ ran: false, reason: "error" }, { status: 500 });
  }
}

export const config = { schedule: "*/3 * * * *" };
