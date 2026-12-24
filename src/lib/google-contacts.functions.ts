import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Google Contatos por loja. Conectar/desconectar: só o proprietário (como WhatsApp e Instagram).
 * Verificar e sincronizar agora: proprietário ou gerente com "Gerenciar equipe". Os tokens ficam em
 * google_contacts_credentials, lidos só aqui no servidor com service_role.
 */
type Db = { rpc: (fn: "is_store_owner" | "has_store_permission", a: Record<string, string>) => PromiseLike<{ data: boolean | null; error: unknown }> };
async function requireOwner(db: Db, storeId: string) {
  const r = await db.rpc("is_store_owner", { _store_id: storeId });
  if (r.error || !r.data) throw new Error("Somente o proprietário conecta ou desconecta a conta Google.");
}
async function requireTeam(db: Db, storeId: string) {
  const r = await db.rpc("has_store_permission", { _store_id: storeId, _perm: "manage_team" });
  if (r.error || !r.data) throw new Error("Sem permissão para gerenciar o Google Contatos desta loja.");
}
async function admin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
}
async function env() {
  const { googleEnv } = await import("./google-contacts");
  return googleEnv(process.env);
}

/** Link do login do Google para esta loja (state assinado com loja + dono, válido por 15 min). */
export const googleContactsConnectUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    await requireOwner(context.supabase as unknown as Db, data.storeId);
    const e = await env();
    if (!e.ready || !e.clientId || !e.clientSecret || !e.redirectUri)
      throw new Error("O Google ainda não foi configurado no servidor (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET e VITE_PUBLIC_APP_URL).");
    const [{ signIgState }, { googleAuthorizeUrl }] = await Promise.all([import("./instagram"), import("./google-contacts")]);
    const state = await signIgState({ s: data.storeId, u: context.userId }, e.clientSecret);
    return { url: googleAuthorizeUrl(e.clientId, e.redirectUri, state) };
  });

/** Desconecta: revoga o acesso no Google e apaga os tokens. A agenda e o registro ficam como estão. */
export const googleContactsDisconnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    await requireOwner(context.supabase as unknown as Db, data.storeId);
    const db = await admin();
    const cred = await db.from("google_contacts_credentials").select("refresh_token").eq("store_id", data.storeId).maybeSingle();
    if (cred.data?.refresh_token) {
      const { revokeGoogleToken } = await import("./google-contacts.server");
      await revokeGoogleToken(fetch, cred.data.refresh_token);
    }
    await db.from("google_contacts_credentials").delete().eq("store_id", data.storeId);
    await db
      .from("google_contacts_connections")
      .update({ status: "desconectado", status_reason: null, updated_at: new Date().toISOString() })
      .eq("store_id", data.storeId);
    return { ok: true };
  });

/** Verifica se o acesso ainda vale e atualiza o estado da conexão. */
export const googleContactsCheck = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    await requireTeam(context.supabase as unknown as Db, data.storeId);
    const e = await env();
    if (!e.clientId || !e.clientSecret) throw new Error("Google não configurado no servidor.");
    const db = await admin();
    const { storeAccessToken, checkGoogleAccess, GoogleAuthError } = await import("./google-contacts.server");
    const now = new Date().toISOString();
    try {
      const token = await storeAccessToken(db, fetch, data.storeId, { clientId: e.clientId, clientSecret: e.clientSecret });
      const total = await checkGoogleAccess(fetch, token);
      await db.from("google_contacts_connections").update({ status: "conectado", status_reason: null, checked_at: now, updated_at: now }).eq("store_id", data.storeId).neq("status", "desconectado");
      return { ok: true, total };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await db
        .from("google_contacts_connections")
        .update({ status: err instanceof GoogleAuthError ? "expirado" : "erro", status_reason: msg.slice(0, 500), checked_at: now, updated_at: now })
        .eq("store_id", data.storeId)
        .neq("status", "desconectado");
      throw new Error(msg);
    }
  });

/** Processa agora a fila desta loja (sem esperar a tarefa agendada). */
export const googleContactsSyncNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    await requireTeam(context.supabase as unknown as Db, data.storeId);
    const { runGoogleContactsSyncWithAdmin } = await import("./google-contacts.server");
    return runGoogleContactsSyncWithAdmin(await admin(), process.env, data.storeId);
  });
