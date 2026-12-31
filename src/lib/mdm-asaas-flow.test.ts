import { beforeEach, describe, expect, it, vi } from "vitest";

// Banco simulado: só o que o servidor lê e as funções que ele chama. As regras do banco têm teste próprio (scripts/testes/mdm-pagamento-asaas.sql).
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown> | null>, rpc: (async () => ({ data: null, error: null })) as (fn: string, a: Record<string, unknown>) => Promise<unknown>, calls: [] as Array<[string, Record<string, unknown>]> }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (t: string) => {
      const q: Record<string, unknown> = { upsert: async () => ({ error: null }), maybeSingle: async () => ({ data: state.tables[t] ?? null, error: null }) };
      for (const k of ["select", "eq", "in", "not"]) q[k] = () => q;
      return q;
    },
    rpc: async (fn: string, a: Row) => { state.calls.push([fn, a]); return state.rpc(fn, a); },
  },
}));
import { handleEvent, mdmAsaas, openCheckout, parseCheckoutEvent } from "./mdm-asaas.server";

const conta = (reply: (m: string, path: string) => Response | Promise<Response>) => {
  const http: Array<{ m: string; path: string; body: Row | null }> = [];
  const f = async (url: string, init: RequestInit) => { const path = String(url).replace(/^.*\/v3/, ""); http.push({ m: init.method!, path, body: init.body ? JSON.parse(String(init.body)) : null }); return reply(init.method!, path); };
  return { http, a: mdmAsaas({ MDM_ASAAS_API_KEY: "$aact_hmlg_x", VITE_PUBLIC_APP_URL: "https://x.com" }, f as unknown as typeof fetch)! };
};
const names = () => state.calls.map(([f]) => f);
const event = parseCheckoutEvent({ id: "evt_1", event: "CHECKOUT_PAID", checkout: { id: "c1", items: [{ value: 1 }] } })!;

beforeEach(() => { state.calls = []; state.tables = { mdm_checkouts: { id: "k", amount: "1200.00", environment: "sandbox" } }; state.rpc = async (fn) => ({ data: fn === "mdm_checkout_apply" ? "pago" : fn === "mdm_org_claim" ? { action: "nada" } : true, error: null }); });

describe("aviso → conferência no Asaas", () => {
  it("valor vem da API, nunca do aviso", async () => {
    const { a } = conta(() => Response.json({ data: [{ id: "p1", status: "RECEIVED", value: 1200, checkoutSession: "c1" }] }));
    expect(await handleEvent(a, event)).toBe("pago");
    expect(state.calls.find(([f]) => f === "mdm_checkout_apply")![1]).toEqual({ _asaas_id: "c1", _state: "pago", _paid: 1200 });
    // O aviso fica processado antes da ativação: uma falha na ativação não faz o Asaas reenviar nem desfaz o pagamento.
    expect(names().slice(-2)).toEqual(["mdm_asaas_event_finish", "mdm_org_claim"]);
    expect(state.calls.find(([f]) => f === "mdm_asaas_event_finish")![1]).toEqual({ _event_id: "evt_1", _ok: true, _result: "pago" });
  });
  it("pagamento pendente não tenta ativar", async () => {
    state.rpc = async (fn) => ({ data: fn === "mdm_checkout_apply" ? "aberto" : true, error: null });
    const { a } = conta(() => Response.json({ data: [{ id: "p1", status: "PENDING", value: 1200, checkoutSession: "c1" }] }));
    await handleEvent(a, event);
    expect(names()).not.toContain("mdm_org_claim");
  });
  it("aviso forjado de pago sem cobrança paga fica pendente", async () => {
    const { a } = conta(() => Response.json({ data: [{ id: "p1", status: "PENDING", value: 1200, checkoutSession: "c1" }] }));
    await handleEvent(a, event);
    expect(state.calls.find(([f]) => f === "mdm_checkout_apply")![1]).toMatchObject({ _state: "pendente", _paid: 0 });
  });
  it("aviso já processado não consulta nem aplica nada", async () => {
    state.rpc = async () => ({ data: false, error: null });
    const { a, http } = conta(() => Response.json({}));
    expect(await handleEvent(a, event)).toBe("duplicado");
    expect(http).toEqual([]);
    expect(names()).toEqual(["mdm_asaas_event_receive"]);
  });
  it("Asaas fora do ar: marca erro e devolve falha para nova entrega", async () => {
    const { a } = conta(() => { throw new Error("timeout"); });
    await expect(handleEvent(a, event)).rejects.toThrow(/não respondeu/);
    expect(state.calls.at(-1)).toEqual(["mdm_asaas_event_finish", expect.objectContaining({ _ok: false })]);
    expect(names()).not.toContain("mdm_checkout_apply");
  });
  it("página de outro sistema ou de outro ambiente é ignorada", async () => {
    const { a, http } = conta(() => Response.json({}));
    state.tables = {};
    expect(await handleEvent(a, event)).toBe("ignorado");
    state.tables = { mdm_checkouts: { id: "k", amount: "1200.00", environment: "producao" } };
    expect(await handleEvent(a, event)).toBe("ignorado");
    expect(http).toEqual([]);
  });
});

describe("abrir a página de pagamento", () => {
  const order = { id: "k", url: null, amount: "1251.60", method: "cartao", quantity: 10, name: "10 certificados · 12 meses", term: 12 };
  const contact = { responsavel: "Ana", documento: "52998224725", email: "a@b.com", telefone: "31999990000" };
  const ok = (m: string, path: string) => Response.json(path.startsWith("/checkouts") ? { id: "c9" } : m === "GET" ? { data: [] } : { id: "cus_1" });
  beforeEach(() => {
    state.tables = { mdm_subscriptions: { contact }, mdm_settings: { card_max_installments: 12 } };
    state.rpc = async (fn) => ({ data: fn === "mdm_checkout_begin" ? order : null, error: null });
  });
  it("cobra o valor do banco, com o cliente vinculado e 3 parcelas", async () => {
    const { a, http } = conta(ok);
    expect(await openCheckout(a, "s1", "u1")).toBe("https://sandbox.asaas.com/checkoutSession/show?id=c9");
    expect(http.at(-1)!.body).toMatchObject({ customer: "cus_1", items: [{ quantity: 1, value: 1251.6 }], installment: { maxInstallmentCount: 3 } });
    expect(names()).toEqual(["mdm_checkout_begin", "mdm_checkout_opened", "mdm_checkout_refs"]);
  });
  it("clique repetido reaproveita a página, sem chamar o Asaas", async () => {
    state.rpc = async () => ({ data: { ...order, url: "https://asaas.com/checkoutSession/show?id=c9" }, error: null });
    const { a, http } = conta(ok);
    expect(await openCheckout(a, "s1", "u1")).toContain("c9");
    expect(http).toEqual([]);
  });
  it("tempo esgotado: nenhum link sai e a reserva é liberada", async () => {
    const { a } = conta((m, path) => { if (path.startsWith("/checkouts")) throw new Error("timeout"); return ok(m, path); });
    await expect(openCheckout(a, "s1", "u1")).rejects.toThrow(/não respondeu/);
    expect(names()).toEqual(["mdm_checkout_begin", "mdm_checkout_failed"]);
  });
  it("conta da plataforma recusa (checkout desabilitado): cliente vê o próximo passo, a equipe vê o motivo", async () => {
    const refusal = { errors: [{ description: "A criação do checkout está desabilitada. Regularize a situação cadastral." }] };
    const { a } = conta((m, path) => (path.startsWith("/checkouts") ? Response.json(refusal, { status: 400 }) : ok(m, path)));
    const err = await openCheckout(a, "s1", "u1").catch((e: Error) => e);
    expect((err as Error).message).toMatch(/Nada foi cobrado. Tente de novo/);
    expect((err as Error).message).not.toMatch(/cadastral/);
    expect(state.calls.find(([f]) => f === "mdm_checkout_failed")![1]).toEqual({ _id: "k", _note: `Asaas: ${refusal.errors[0]!.description}` });
  });
  it("CPF recusado ao cadastrar o cliente: a mensagem do Asaas chega ao cliente para ele corrigir", async () => {
    const { a } = conta((m, path) => (path.startsWith("/customers") && m === "POST" ? Response.json({ errors: [{ description: "O CPF/CNPJ informado é inválido." }] }, { status: 400 }) : ok(m, path)));
    await expect(openCheckout(a, "s1", "u1")).rejects.toThrow(/CPF\/CNPJ informado é inválido/);
  });
});
