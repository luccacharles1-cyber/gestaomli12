import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Instagram Direct. Conexão (conectar, desconectar, histórico): só o proprietário, como a integração do
 * WhatsApp. Conversas e envio: permissão de atendimento (attend_chats). A loja é validada em toda operação.
 */
async function requireOwner(
  db: {
    rpc: (
      fn: "is_store_owner",
      a: { _store_id: string },
    ) => PromiseLike<{ data: boolean | null; error: unknown }>;
  },
  storeId: string,
) {
  const r = await db.rpc("is_store_owner", { _store_id: storeId });
  if (r.error || !r.data) throw new Error("Somente o proprietário gerencia a integração.");
}
async function admin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Link do Login do Instagram para esta loja (state assinado com loja + usuário, válido por 15 min). */
export const instagramConnectUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    await requireOwner(context.supabase, data.storeId);
    const [{ igEnv }, { signIgState, igAuthorizeUrl }] = await Promise.all([
      import("./instagram.server"),
      import("./instagram"),
    ]);
    const env = igEnv();
    if (!env.ready || !env.appId || !env.appSecret || !env.redirectUri)
      throw new Error(
        "O Instagram ainda não foi configurado no servidor (INSTAGRAM_APP_ID, INSTAGRAM_APP_SECRET e INSTAGRAM_REDIRECT_BASE_URL).",
      );
    const state = await signIgState({ s: data.storeId, u: context.userId }, env.appSecret);
    return { url: igAuthorizeUrl(env.appId, env.redirectUri, state) };
  });

/** Desconecta: apaga o token e para de receber/enviar. As conversas já gravadas continuam no CRM. */
export const instagramDisconnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    await requireOwner(context.supabase, data.storeId);
    const db = await admin();
    await db.from("instagram_credentials").delete().eq("store_id", data.storeId);
    await db
      .from("instagram_connections")
      .update({ status: "desconectado", status_reason: null, updated_at: new Date().toISOString() })
      .eq("store_id", data.storeId);
    return { ok: true };
  });

/** Carrega de novo o histórico que a Meta permite (20 mensagens mais recentes por conversa). */
export const instagramSyncHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    await requireOwner(context.supabase, data.storeId);
    const db = await admin();
    const { storeConnection, importHistory } = await import("./instagram.server");
    const { connection, token } = await storeConnection(db, data.storeId);
    const r = await importHistory(db, data.storeId, connection.ig_user_id, token);
    const note = r.error
      ? `Histórico não carregado: ${r.error}`
      : `Carregadas ${r.messages} mensagem(ns) de ${r.conversations} conversa(s). A Meta só libera as 20 mensagens mais recentes de cada conversa.`;
    await db
      .from("instagram_connections")
      .update({ history_imported_at: new Date().toISOString(), history_note: note })
      .eq("store_id", data.storeId);
    if (r.error) throw new Error(note);
    return r;
  });

/** Responde por texto. Confere a janela de 24 h, envia pela Meta e grava a resposta com o vendedor. */
export const instagramSend = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      storeId: z.string().uuid(),
      conversationId: z.string().uuid(),
      clientToken: z.string().uuid(),
      text: z.string().trim().min(1).max(1000),
    }),
  )
  .handler(async ({ data, context }) => {
    const perm = await context.supabase.rpc("has_store_permission", {
      _store_id: data.storeId,
      _perm: "attend_chats",
    });
    if (perm.error || !perm.data) throw new Error("Sem permissão para atender conversas.");
    // Leitura com a sessão do vendedor: o RLS garante que a conversa é da loja dele.
    const conv = await context.supabase
      .from("conversations")
      .select("id, store_id, channel, phone, last_inbound_at")
      .eq("id", data.conversationId)
      .eq("store_id", data.storeId)
      .maybeSingle();
    if (conv.error || !conv.data || conv.data.channel !== "instagram")
      throw new Error("Conversa não encontrada nesta loja.");
    const { igWindowOpen } = await import("./instagram");
    if (!igWindowOpen(conv.data.last_inbound_at))
      throw new Error(
        "Fora da janela de 24 horas: pelas regras da Meta, só é possível responder até 24 horas depois da última mensagem do cliente.",
      );
    const db = await admin();
    const dup = await db
      .from("messages")
      .select("id")
      .eq("client_token", data.clientToken)
      .maybeSingle();
    if (dup.data) return { ok: true, messageId: dup.data.id as string };
    const { storeConnection, sendText, storeMessage, markExpired } =
      await import("./instagram.server");
    const { connection, token } = await storeConnection(db, data.storeId);
    const sent = await sendText(connection.ig_user_id, token, conv.data.phone, data.text);
    if (!sent.ok) {
      if (sent.expired) await markExpired(db, data.storeId, sent.message);
      throw new Error(sent.message);
    }
    const id = await storeMessage(db, {
      storeId: data.storeId,
      igsid: conv.data.phone,
      direction: "out",
      mid: sent.mid,
      body: data.text,
      type: "text",
      sentAt: new Date().toISOString(),
      sentBy: context.userId,
      clientToken: data.clientToken,
      countUnread: false,
    });
    return { ok: true, messageId: id };
  });
