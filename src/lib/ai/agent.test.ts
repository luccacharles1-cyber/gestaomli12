import { describe, expect, it, vi } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { runAgentStep, type AiStore, type StoredMessage } from "./agent.server";
import { aiConfig } from "./config.server";
import { runTool, type ToolCtx } from "./tools.server";

// Testes sem rede: o cliente da Claude API é simulado (nenhuma chamada real, nenhuma chave).
const cfg = { ...aiConfig({ ANTHROPIC_API_KEY: "x" }), stepBudgetMs: 60_000 };

function memStore(initial: StoredMessage[] = [], allow = true) {
  const msgs = [...initial];
  const usage: number[][] = [];
  const states: string[] = [];
  const store: AiStore = {
    loadMessages: async () => [...msgs],
    appendMessage: async (_c, m) => { msgs.push(m); },
    setState: async (_c, s) => { states.push(s); },
    trackUsage: async (i, o) => { usage.push([i, o]); return allow; },
    log: async () => {},
  };
  return { store, msgs, usage, states };
}

const fakeDb = (rows: Record<string, unknown[]>, rpc: (n: string, a: unknown) => unknown = () => ({ data: null, error: null })) => {
  const q = (t: string) => {
    const b: any = { _t: t };
    for (const m of ["select", "eq", "gte", "is", "order", "limit"]) b[m] = () => b;
    b.maybeSingle = async () => ({ data: (rows[t] ?? [])[0] ?? null, error: null });
    b.then = (res: (v: unknown) => void) => res({ data: rows[t] ?? [], error: null });
    return b;
  };
  return { from: q, rpc: async (n: string, a: unknown) => rpc(n, a) };
};

const ctx = (db: unknown, over: Partial<ToolCtx> = {}): ToolCtx => ({
  db, storeId: "s1", userId: "u1", conversationId: "c1",
  perms: { viewFinance: false, viewCosts: false, attendChats: false },
  integrations: { mercadoPhoneConnected: true, mercadoPhoneSalesEnabled: false }, ...over,
});

const msg = (content: unknown[], stop: string): Anthropic.Beta.BetaMessage =>
  ({ id: "m", type: "message", role: "assistant", model: cfg.model, content, stop_reason: stop, stop_details: null, usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Beta.BetaMessage);

describe("laço do MLI AI Admin", () => {
  it("usa a ferramenta, devolve o resultado e termina; grava tudo e registra o uso", async () => {
    const create = vi.fn()
      .mockResolvedValueOnce(msg([{ type: "tool_use", id: "t1", name: "resumo_vendas", input: { dias: 7 } }], "tool_use"))
      .mockResolvedValueOnce(msg([{ type: "text", text: "Foram 2 vendas, R$ 5.000,00." }], "end_turn"));
    const { store, msgs, usage, states } = memStore([{ role: "user", content: [{ type: "text", text: "Como foram as vendas?" }] }]);
    const db = fakeDb({ sales: [{ total: "3000.00", status: "concluida" }, { total: "2000.00", status: "concluida" }, { total: "900", status: "cancelada" }] });
    const r = await runAgentStep({ client: { create } as any, store, cfg, conversationId: "c1", tools: ctx(db) });
    expect(r).toMatchObject({ done: true, text: "Foram 2 vendas, R$ 5.000,00.", stopReason: "end_turn" });
    const call = create.mock.calls[0]![0];
    expect(call).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default", betas: ["server-side-fallback-2026-07-01"], output_config: { effort: "medium" } });
    expect(call.tools.every((t: { strict?: boolean }) => t.strict)).toBe(true);
    const toolResult = (msgs[2]!.content as any[])[0];
    expect(JSON.parse(toolResult.content)).toMatchObject({ vendas: 2, faturamento: expect.stringMatching(/^R\$\s5\.000,00$/), canceladas: 1 });
    expect(usage).toEqual([[0, 0], [100, 20], [100, 20]]);
    expect(states.at(-1)).toBe("idle");
  });

  it("agente desligado ou limite diário atingido: não chama o modelo", async () => {
    const create = vi.fn();
    const { store } = memStore([], false);
    const r = await runAgentStep({ client: { create } as any, store, cfg, conversationId: "c1", tools: ctx(fakeDb({})) });
    expect(r).toMatchObject({ done: true, stopReason: "blocked" });
    expect(create).not.toHaveBeenCalled();
  });

  it("sem tempo na etapa: devolve done:false e a próxima etapa retoma a ferramenta pendente", async () => {
    let t = 0;
    const create = vi.fn().mockImplementation(async () => { t += 10_000; return msg([{ type: "tool_use", id: "t9", name: "status_integracoes", input: {} }], "tool_use"); });
    const { store, msgs } = memStore([{ role: "user", content: [{ type: "text", text: "Como está o WhatsApp?" }] }]);
    const short = { ...cfg, stepBudgetMs: 9000 };
    const r1 = await runAgentStep({ client: { create } as any, store, cfg: short, conversationId: "c1", tools: ctx(fakeDb({})), now: () => t });
    expect(r1).toMatchObject({ done: false, reason: "budget" });
    expect(msgs.at(-1)!.role).toBe("assistant"); // tool_use sem resultado ainda
    create.mockReset().mockResolvedValueOnce(msg([{ type: "text", text: "WhatsApp não conectado." }], "end_turn"));
    const r2 = await runAgentStep({ client: { create } as any, store, cfg, conversationId: "c1", tools: ctx(fakeDb({})) });
    expect(r2).toMatchObject({ done: true, text: "WhatsApp não conectado." });
    expect((msgs[2]!.content as any[])[0]).toMatchObject({ type: "tool_result", tool_use_id: "t9" });
  });

  it("recusa e erro de autenticação da Claude API são tratados sem lançar", async () => {
    const { store } = memStore([{ role: "user", content: [{ type: "text", text: "x" }] }]);
    const refuse = vi.fn().mockResolvedValue(msg([], "refusal"));
    expect(await runAgentStep({ client: { create: refuse } as any, store, cfg, conversationId: "c1", tools: ctx(fakeDb({})) })).toMatchObject({ stopReason: "refusal" });
    const authErr = vi.fn().mockRejectedValue(new Anthropic.AuthenticationError(401, { error: { message: "invalid x-api-key" } }, "invalid", new Headers()));
    const r = await runAgentStep({ client: { create: authErr } as any, store, cfg, conversationId: "c1", tools: ctx(fakeDb({})) });
    expect(r).toMatchObject({ stopReason: "error" });
    expect((r as { text: string }).text).toContain("ANTHROPIC_API_KEY");
    expect(JSON.stringify(r)).not.toContain("invalid x-api-key");
  });
});

describe("ferramentas", () => {
  it("propor_alteracao só cria pedido via RPC (nunca executa)", async () => {
    const rpc = vi.fn().mockReturnValue({ data: "req-1", error: null });
    const out = await runTool("propor_alteracao", { acao: "crm.task.create", resumo: "Ligar para a cliente amanhã", parametros_json: "{\"data\":\"2026-12-01\"}" }, ctx(fakeDb({}, rpc)));
    expect(out.isError).toBe(false);
    expect(rpc).toHaveBeenCalledWith("ai_request_create", expect.objectContaining({ _action: "crm.task.create", _params: { data: "2026-12-01" } }));
    expect(JSON.parse(out.content)).toMatchObject({ status: "pendente" });
  });
  it("rejeita entradas inválidas e ferramentas desconhecidas", async () => {
    expect((await runTool("resumo_vendas", { dias: 999 }, ctx(fakeDb({})))).isError).toBe(true);
    expect((await runTool("cancelar_venda", {}, ctx(fakeDb({})))).isError).toBe(true);
    expect((await runTool("propor_alteracao", { acao: "crm.task.create", resumo: "abc", parametros_json: "[1]" }, ctx(fakeDb({})))).isError).toBe(true);
  });
  it("sem permissão de atendimento, status_integracoes omite mensagens", async () => {
    const out = await runTool("status_integracoes", {}, ctx(fakeDb({ whatsapp_connections: [{ display_phone: "+55 31 9208-4578", mode: "producao", last_error: null }] })));
    const j = JSON.parse(out.content);
    expect(j.whatsapp).toMatchObject({ conectado: true, ultima_mensagem_recebida: null });
    expect(j.observacao).toMatch(/Sem permissão/);
  });
});

describe("configuração", () => {
  it("sem chave: não configurado; valores inválidos voltam ao padrão", () => {
    expect(aiConfig({}).configured).toBe(false);
    expect(aiConfig({ AI_ADMIN_EFFORT: "max", AI_ADMIN_STEP_BUDGET_MS: "1" })).toMatchObject({ effort: "medium", stepBudgetMs: 9000, model: "claude-opus-5-5" });
  });
});
