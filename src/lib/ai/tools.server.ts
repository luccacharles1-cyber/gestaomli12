// Ferramentas do MLI AI Admin. SOMENTE SERVIDOR.
// Toda leitura usa o cliente Supabase DO USUÁRIO (RLS): o agente nunca vê mais do que a pessoa vê.
// A única ferramenta que grava é propor_alteracao, e ela só cria um pedido para aprovação humana.
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { toCents } from "../money";
import { classifyReturns } from "../crm";
import { todayISO } from "../format";

export type ToolCtx = {
  db: any;                       // cliente Supabase autenticado como o usuário
  storeId: string;
  userId: string;
  conversationId: string;
  perms: { viewFinance: boolean; viewCosts: boolean; attendChats: boolean };
  integrations: { mercadoPhoneConnected: boolean; mercadoPhoneSalesEnabled: boolean };
};

const ACTIONS = ["crm.task.create", "crm.task.reschedule", "crm.task.complete", "crm.opportunity.stage", "whatsapp.message.send", "other"] as const;

export const AI_TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: "resumo_vendas",
    description: "Resumo das vendas concluídas da loja nos últimos N dias (quantidade, faturamento, ticket médio e canceladas). Use para perguntas sobre desempenho de vendas.",
    strict: true,
    input_schema: { type: "object", properties: { dias: { type: "integer", description: "Período em dias, de 1 a 90." } }, required: ["dias"], additionalProperties: false },
  },
  {
    name: "retornos_crm",
    description: "Situação dos retornos (follow-ups) das negociações em aberto do usuário atual: hoje, atrasados, sem retorno marcado e próximos.",
    strict: true,
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "status_integracoes",
    description: "Situação das integrações da loja (WhatsApp e Mercado Phone): conexão, último erro registrado e última mensagem recebida, sem expor chaves.",
    strict: true,
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "propor_alteracao",
    description: "Cria um PEDIDO de alteração para aprovação humana (não executa nada). Use para qualquer mudança no CRM ou mensagem de WhatsApp.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        acao: { type: "string", enum: [...ACTIONS], description: "Tipo de alteração." },
        resumo: { type: "string", description: "Frase curta, em português, dizendo o que será feito e por quê." },
        parametros_json: { type: "string", description: "Parâmetros da alteração em JSON (ex.: {\"cliente\":\"...\",\"data\":\"2026-12-01\"})." },
      },
      required: ["acao", "resumo", "parametros_json"],
      additionalProperties: false,
    },
  },
];

const Inputs = {
  resumo_vendas: z.object({ dias: z.number().int().min(1).max(90) }),
  retornos_crm: z.object({}),
  status_integracoes: z.object({}),
  propor_alteracao: z.object({ acao: z.enum(ACTIONS), resumo: z.string().min(3).max(1000), parametros_json: z.string().max(8000) }),
};

export type ToolOutcome = { content: string; isError: boolean };
const ok = (data: unknown): ToolOutcome => ({ content: JSON.stringify(data), isError: false });
const fail = (msg: string): ToolOutcome => ({ content: JSON.stringify({ erro: msg }), isError: true });
const brl = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export async function runTool(name: string, input: unknown, ctx: ToolCtx): Promise<ToolOutcome> {
  const schema = (Inputs as Record<string, z.ZodTypeAny>)[name];
  if (!schema) return fail(`Ferramenta desconhecida: ${name}`);
  const parsed = schema.safeParse(input);
  if (!parsed.success) return fail("Parâmetros inválidos para a ferramenta.");
  try {
    switch (name) {
      case "resumo_vendas": {
        const { dias } = parsed.data as { dias: number };
        const since = new Date(Date.now() - dias * 86400_000).toISOString();
        const r = await ctx.db.from("sales").select("total, status").eq("store_id", ctx.storeId).gte("created_at", since);
        if (r.error) return fail("Não foi possível ler as vendas.");
        const rows = (r.data ?? []) as { total: string | number; status: string }[];
        const done = rows.filter((s) => s.status === "concluida");
        const total = done.reduce((a, s) => a + toCents(s.total), 0);
        return ok({ periodo_dias: dias, vendas: done.length, faturamento: brl(total), ticket_medio: done.length ? brl(Math.round(total / done.length)) : null, canceladas: rows.length - done.length });
      }
      case "retornos_crm": {
        const [o, t] = await Promise.all([
          ctx.db.from("opportunities").select("id, owner_id, stage, client_id, desired_model, clients(name)").eq("store_id", ctx.storeId),
          ctx.db.from("crm_tasks").select("id, opportunity_id, due_at, done_at").eq("store_id", ctx.storeId).is("done_at", null),
        ]);
        if (o.error || t.error) return fail("Não foi possível ler o CRM.");
        type Opp = { id: string; owner_id: string; stage: string; desired_model: string | null; clients: { name?: string } | null };
        type Task = { id: string; opportunity_id: string | null; due_at: string; done_at: string | null };
        const r = classifyReturns<Opp, Task>((o.data ?? []) as Opp[], (t.data ?? []) as Task[], ctx.userId, todayISO());
        const names = (xs: { opp: Opp }[]) =>
          xs.slice(0, 8).map((x) => [x.opp.clients?.name ?? "cliente", x.opp.desired_model].filter(Boolean).join(" · "));
        return ok({ hoje: { total: r.hoje.length, itens: names(r.hoje) }, atrasados: { total: r.atrasados.length, itens: names(r.atrasados) }, sem_retorno: { total: r.semRetorno.length, itens: names(r.semRetorno) }, proximos: r.futuros.length });
      }
      case "status_integracoes": {
        const conn = await ctx.db.from("whatsapp_connections").select("display_phone, mode, status, last_error, validated_at, last_event, last_event_at").eq("store_id", ctx.storeId).maybeSingle();
        let lastInbound: string | null = null;
        if (ctx.perms.attendChats) {
          const c = await ctx.db.from("conversations").select("last_inbound_at").eq("store_id", ctx.storeId).eq("channel", "whatsapp").order("last_inbound_at", { ascending: false, nullsFirst: false }).limit(1);
          lastInbound = c.data?.[0]?.last_inbound_at ?? null;
        }
        const sendFail = ctx.perms.attendChats
          ? await ctx.db.from("messages").select("error, created_at").eq("store_id", ctx.storeId).eq("direction", "out").eq("status", "failed").order("created_at", { ascending: false }).limit(1)
          : { data: [] };
        return ok({
          whatsapp: conn.data ? { vinculado: true, envios_liberados: conn.data.status === "conectado", estado: conn.data.status, numero: conn.data.display_phone, modo: conn.data.mode, ultima_verificacao_confirmada: conn.data.validated_at ?? null, ultimo_erro_verificacao: conn.data.last_error ?? null, ultimo_aviso_meta: conn.data.last_event ? { evento: conn.data.last_event, em: conn.data.last_event_at } : null, ultima_mensagem_recebida: lastInbound, ultimo_envio_com_falha: sendFail.data?.[0] ?? null } : { vinculado: false },
          mercado_phone: { conectado: ctx.integrations.mercadoPhoneConnected, envio_de_vendas_ativo: ctx.integrations.mercadoPhoneSalesEnabled },
          observacao: ctx.perms.attendChats ? undefined : "Sem permissão de atendimento: detalhes de mensagens omitidos.",
        });
      }
      case "propor_alteracao": {
        const p = parsed.data as { acao: string; resumo: string; parametros_json: string };
        let params: unknown;
        try { params = JSON.parse(p.parametros_json || "{}"); } catch { return fail("parametros_json não é um JSON válido."); }
        if (typeof params !== "object" || params === null || Array.isArray(params)) return fail("parametros_json deve ser um objeto.");
        const r = await ctx.db.rpc("ai_request_create", { _store_id: ctx.storeId, _conversation_id: ctx.conversationId, _action: p.acao, _params: params, _summary: p.resumo });
        if (r.error) return fail(`Pedido não criado: ${r.error.message}`);
        return ok({ pedido_id: r.data, status: "pendente", mensagem: "Pedido criado. Aguarda aprovação de uma pessoa autorizada; nada foi executado." });
      }
    }
    return fail("Ferramenta sem implementação.");
  } catch {
    return fail("Erro ao executar a ferramenta.");
  }
}
