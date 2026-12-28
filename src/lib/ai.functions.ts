import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { dbError } from "@/lib/public-error";

// MLI AI Admin — funções do servidor (TanStack Start → função síncrona da Netlify).
// Autenticação: requireSupabaseAuth (JWT do usuário). Autorização: has_store_permission('use_ai') + RLS.

async function can(db: any, storeId: string, perm: string) {
  const r = await db.rpc("has_store_permission", { _store_id: storeId, _perm: perm });
  return !r.error && r.data === true;
}

async function requireAi(db: any, storeId: string) {
  if (!(await can(db, storeId, "use_ai"))) throw new Error("Sem permissão para usar o MLI AI Admin. Peça ao proprietário em Configurações → Equipe.");
}

/** Situação do agente para a tela: chave configurada (sem revelar), ligado na loja, permissão do usuário. */
export const aiStatus = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const { aiConfig } = await import("./ai/config.server");
    const cfg = aiConfig();
    const canUse = await can(context.supabase, data.storeId, "use_ai");
    const s = canUse ? await (context.supabase as any).from("ai_settings").select("enabled, daily_token_limit").eq("store_id", data.storeId).maybeSingle() : { data: null };
    return { configured: cfg.configured, model: cfg.model, canUse, enabled: Boolean(s.data?.enabled), dailyTokenLimit: s.data?.daily_token_limit ?? null };
  });

async function step(context: { supabase: any; userId: string }, storeId: string, conversationId: string) {
  const [{ aiConfig }, agent, Anthropic] = await Promise.all([import("./ai/config.server"), import("./ai/agent.server"), import("@anthropic-ai/sdk")]);
  const cfg = aiConfig();
  if (!cfg.configured) return { done: true as const, text: "Claude API ainda não configurada no servidor (ANTHROPIC_API_KEY).", stopReason: "not_configured" };
  const db = context.supabase;
  const [viewFinance, viewCosts, attendChats] = await Promise.all([can(db, storeId, "view_finance"), can(db, storeId, "view_costs"), can(db, storeId, "attend_chats")]);
  const client = new Anthropic.default({ apiKey: process.env["ANTHROPIC_API_KEY"] });
  return agent.runAgentStep({
    client: client.beta.messages, cfg, conversationId,
    store: agent.supabaseAiStore(db, storeId),
    tools: {
      db, storeId, userId: context.userId, conversationId,
      perms: { viewFinance, viewCosts, attendChats },
      integrations: {
        mercadoPhoneConnected: Boolean(process.env["MERCADO_PHONE_API_KEY"]) && process.env["MERCADO_PHONE_STORE_ID"] === storeId,
        mercadoPhoneSalesEnabled: process.env["MERCADO_PHONE_SALES_ENABLED"] === "true",
      },
    },
  });
}

/** Envia uma mensagem do usuário e roda uma etapa do agente. */
export const aiSend = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), conversationId: z.string().uuid().optional(), text: z.string().trim().min(1).max(4000) }))
  .handler(async ({ data, context }) => {
    const db = context.supabase as any;
    await requireAi(db, data.storeId);
    let conversationId = data.conversationId;
    if (!conversationId) {
      const c = await db.from("ai_conversations").insert({ store_id: data.storeId, user_id: context.userId, title: data.text.slice(0, 80) }).select("id").single();
      if (c.error) throw dbError("ai", c.error);
      conversationId = c.data.id as string;
    } else {
      const c = await db.from("ai_conversations").select("state, user_id").eq("id", conversationId).eq("store_id", data.storeId).maybeSingle();
      if (!c.data || c.data.user_id !== context.userId) throw new Error("Conversa não encontrada.");
      if (c.data.state === "running") throw new Error("O agente ainda está trabalhando nesta conversa. Aguarde.");
    }
    const m = await db.from("ai_messages").insert({ conversation_id: conversationId, store_id: data.storeId, role: "user", content: [{ type: "text", text: data.text }] });
    if (m.error) throw dbError("ai", m.error);
    const r = await step(context as any, data.storeId, conversationId);
    return { conversationId, ...r };
  });

/** Continua o trabalho de uma conversa que ficou pendente (limite de tempo da etapa). */
export const aiContinue = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), conversationId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const db = context.supabase as any;
    await requireAi(db, data.storeId);
    const c = await db.from("ai_conversations").select("user_id").eq("id", data.conversationId).eq("store_id", data.storeId).maybeSingle();
    if (!c.data || c.data.user_id !== context.userId) throw new Error("Conversa não encontrada.");
    const r = await step(context as any, data.storeId, data.conversationId);
    return { conversationId: data.conversationId, ...r };
  });

/** Aprova ou rejeita um pedido do agente (a execução fica para a fase 5). */
export const aiDecideRequest = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ requestId: z.string().uuid(), approve: z.boolean(), note: z.string().max(500).optional() }))
  .handler(async ({ data, context }) => {
    const r = await (context.supabase as any).rpc("ai_request_decide", { _id: data.requestId, _approve: data.approve, _note: data.note ?? null });
    if (r.error) throw dbError("ai", r.error);
    return { status: r.data as string };
  });
