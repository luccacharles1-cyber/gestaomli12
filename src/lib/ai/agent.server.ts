// Laço do MLI AI Admin (Claude API, Messages + ferramentas). SOMENTE SERVIDOR.
// Roda em ETAPAS curtas para caber no tempo das funções síncronas da Netlify: cada etapa faz até
// `maxIterations` chamadas ao modelo dentro de `stepBudgetMs`, grava tudo em ai_messages (append-only,
// blocos guardados como vieram) e devolve `done:false` quando ainda há trabalho — a tela chama de novo.
import Anthropic from "@anthropic-ai/sdk";
import { AI_SYSTEM_PROMPT } from "./prompt";
import { AI_TOOLS, runTool, type ToolCtx } from "./tools.server";
import type { AiConfig } from "./config.server";
import { dbError } from "@/lib/public-error";

export type StoredMessage = { role: "user" | "assistant"; content: Anthropic.Beta.BetaContentBlockParam[] };

export interface AiStore {
  loadMessages(conversationId: string): Promise<StoredMessage[]>;
  appendMessage(conversationId: string, msg: StoredMessage, usage?: unknown): Promise<void>;
  setState(conversationId: string, state: "idle" | "running" | "error", error?: string | null): Promise<void>;
  /** Pré-checagem (0,0) e registro de uso; false = agente desligado ou limite diário atingido. */
  trackUsage(input: number, output: number): Promise<boolean>;
  log(event: string, detail?: Record<string, unknown>): Promise<void>;
}

type MessagesClient = Pick<Anthropic["beta"]["messages"], "create">;

export type StepResult =
  | { done: true; text: string; stopReason: string }
  | { done: false; reason: "budget" | "timeout" | "rate_limited"; text: string }
  | { done: true; text: string; stopReason: "blocked" | "refusal" | "error"; error?: string };

const textOf = (content: Anthropic.Beta.BetaContentBlock[]) =>
  content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("\n").trim();

/** A última mensagem guardada é um assistant com tool_use sem resposta? (etapa anterior interrompida) */
function pendingToolUses(history: StoredMessage[]): Anthropic.Beta.BetaToolUseBlock[] {
  const last = history[history.length - 1];
  if (!last || last.role !== "assistant") return [];
  return (last.content as Anthropic.Beta.BetaContentBlock[]).filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
}

export async function runAgentStep(opts: {
  client: MessagesClient; store: AiStore; cfg: AiConfig; conversationId: string; tools: ToolCtx; now?: () => number;
}): Promise<StepResult> {
  const { client, store, cfg, conversationId } = opts;
  const now = opts.now ?? Date.now;
  const deadline = now() + cfg.stepBudgetMs;
  let lastText = "";

  if (!(await store.trackUsage(0, 0))) {
    await store.setState(conversationId, "idle");
    return { done: true, text: "O MLI AI Admin está desligado nesta loja ou o limite diário de uso foi atingido.", stopReason: "blocked" };
  }
  await store.setState(conversationId, "running");
  let history = await store.loadMessages(conversationId);

  // Retoma ferramentas pendentes de uma etapa interrompida antes de chamar o modelo de novo.
  const pending = pendingToolUses(history);
  if (pending.length) {
    const results = await execTools(pending, opts.tools);
    const msg: StoredMessage = { role: "user", content: results };
    await store.appendMessage(conversationId, msg);
    history = [...history, msg];
  }

  for (let i = 0; i < cfg.maxIterations; i++) {
    const remaining = deadline - now();
    if (remaining < 2500) { await store.setState(conversationId, "running"); return { done: false, reason: "budget", text: lastText }; }
    let res: Anthropic.Beta.BetaMessage;
    try {
      res = await client.create(
        {
          model: cfg.model,
          max_tokens: cfg.maxTokens,
          system: [{ type: "text", text: AI_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
          tools: AI_TOOLS,
          messages: history as Anthropic.Beta.BetaMessageParam[],
          output_config: { effort: cfg.effort },
          // Em uma recusa por política, a API refaz a mesma requisição num modelo de reserva.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
        },
        { timeout: Math.max(2000, remaining - 500), maxRetries: 0 },
      );
    } catch (e) {
      if (e instanceof Anthropic.RateLimitError) { await store.setState(conversationId, "running"); return { done: false, reason: "rate_limited", text: lastText }; }
      if (e instanceof Anthropic.APIConnectionTimeoutError) { await store.setState(conversationId, "running"); return { done: false, reason: "timeout", text: lastText }; }
      const msg = e instanceof Anthropic.AuthenticationError ? "Chave da Anthropic inválida ou ausente no servidor (ANTHROPIC_API_KEY)."
        : e instanceof Anthropic.APIError ? `Erro ${e.status ?? ""} da Claude API.` : "Falha ao falar com a Claude API.";
      await store.setState(conversationId, "error", msg);
      await store.log("model.error", { status: e instanceof Anthropic.APIError ? e.status : null });
      return { done: true, text: msg, stopReason: "error", error: msg };
    }

    await store.trackUsage(res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0), res.usage.output_tokens);
    const assistant: StoredMessage = { role: "assistant", content: res.content as unknown as Anthropic.Beta.BetaContentBlockParam[] };
    await store.appendMessage(conversationId, assistant, res.usage);
    history = [...history, assistant];
    lastText = textOf(res.content) || lastText;

    if (res.stop_reason === "refusal") {
      await store.setState(conversationId, "idle");
      return { done: true, text: lastText || "Não posso ajudar com esse pedido.", stopReason: "refusal" };
    }
    if (res.stop_reason === "pause_turn") continue;
    const uses = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (res.stop_reason !== "tool_use" || !uses.length) {
      await store.setState(conversationId, "idle");
      return { done: true, text: lastText, stopReason: res.stop_reason ?? "end_turn" };
    }
    if (res.stop_reason === "tool_use" && res.content.some((b) => b.type === "tool_use") && now() > deadline) {
      // Sem tempo para executar as ferramentas: a próxima etapa as executa (pendingToolUses).
      return { done: false, reason: "budget", text: lastText };
    }
    const results = await execTools(uses, opts.tools);
    const toolMsg: StoredMessage = { role: "user", content: results };
    await store.appendMessage(conversationId, toolMsg);
    history = [...history, toolMsg];
  }
  return { done: false, reason: "budget", text: lastText };
}

async function execTools(uses: Anthropic.Beta.BetaToolUseBlock[], ctx: ToolCtx): Promise<Anthropic.Beta.BetaToolResultBlockParam[]> {
  // Todas as respostas numa única mensagem de usuário (necessário para chamadas paralelas).
  return Promise.all(uses.map(async (u) => {
    const r = await runTool(u.name, u.input, ctx);
    return { type: "tool_result" as const, tool_use_id: u.id, content: r.content, ...(r.isError ? { is_error: true } : {}) };
  }));
}

/** Repositório real (tabelas ai_*), sempre com o cliente do usuário (RLS). */
export function supabaseAiStore(db: any, storeId: string): AiStore {
  return {
    async loadMessages(conversationId) {
      const r = await db.from("ai_messages").select("role, content").eq("conversation_id", conversationId).order("id");
      if (r.error) throw dbError("agent", r.error);
      return (r.data ?? []) as StoredMessage[];
    },
    async appendMessage(conversationId, msg, usage) {
      const r = await db.from("ai_messages").insert({ conversation_id: conversationId, store_id: storeId, role: msg.role, content: msg.content, usage: usage ?? null });
      if (r.error) throw dbError("agent", r.error);
    },
    async setState(conversationId, state, error = null) {
      await db.from("ai_conversations").update({ state, last_error: error, updated_at: new Date().toISOString() }).eq("id", conversationId);
    },
    async trackUsage(input, output) {
      const r = await db.rpc("ai_track_usage", { _store_id: storeId, _input: input, _output: output });
      return !r.error && r.data === true;
    },
    async log(event, detail = {}) {
      await db.rpc("ai_log", { _store_id: storeId, _conversation_id: null, _event: event, _detail: detail });
    },
  };
}
