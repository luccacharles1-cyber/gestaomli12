import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSalePayload, checkDevices, distributeDiscount, findRemoteByMarker, mpDate, resolvePaymentMethod, saleMarker, type GestaoSale } from "./mercado-phone-sales";
import { syncSale, type SyncRepo, type SyncRow } from "./mercado-phone-sync.server";
import { _resetMpCooldown, mpPostSale } from "./mercado-phone.server";

// Formas reais da DELUCCA no Mercado Phone (lidas em GET /finance/payment-methods).
const METHODS = [{ id: 10980, name: "CARTAO DE CREDITO" }, { id: 10981, name: "PIX" }, { id: 10982, name: "DINHEIRO" }, { id: 11239, name: "APARELHO" }, { id: 46504, name: "INFINITY" }, { id: 62914, name: "LEANSPAY" }];
const STOCK = [{ id: 10934347, imei: "355901946895257", imei2: "355901946592946", quantidade: 1 }, { id: 555, imei: null, imei2: null, quantidade: 4, sku: "CAPA-15" }];
const SALE: GestaoSale = {
  id: "8d0f6a2e-0000-4000-8000-000000000001", receiptNumber: 23, createdAt: "2026-11-28T17:30:00Z", total: 4700, discount: 100, tradeInValue: 1000,
  devices: [{ deviceId: "d1", imei1: "355901946895257", imei2: null, price: 4800, label: "iPhone 14 Pro Max" }],
  products: [], payments: [{ method: "pix", amount: 1700, installments: null }, { method: "cartao_credito", amount: 2000, installments: 10 }],
  client: { name: "Cliente Exemplo", document: null, whatsapp: null },
};

describe("montagem da venda para o Mercado Phone", () => {
  it("vincula o aparelho pelo IMEI ao produtoId do estoque e envia preço, desconto, troca e pagamentos", () => {
    const r = buildSalePayload(SALE, { stock: STOCK, methods: METHODS });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.payload).toMatchObject({
      dataVenda: "2026-11-28 14:30", status: "concluido", totalVenda: 4700,
      itens: [{ produtoId: 10934347, quantidade: 1, valorUnitario: 4800, desconto: 100, valorTotal: 4700 }],
      pagamentos: [{ formaPagamentoId: 10981, valor: 1700, parcela: null }, { formaPagamentoId: 10980, valor: 2000, parcela: 10 }, { formaPagamentoId: 11239, valor: 1000, parcela: null }],
    });
    expect(r.payload.observacao).toContain(saleMarker(SALE.id));
    expect(r.payload.observacao).toContain("Cliente Exemplo");
  });
  it("recusa (sem enviar) quando o aparelho não está no estoque ou a forma de pagamento não existe lá", () => {
    const r = buildSalePayload({ ...SALE, devices: [{ ...SALE.devices[0]!, imei1: "350000000000000" }], payments: [{ method: "crediario", amount: 3700, installments: 10 }] }, { stock: STOCK, methods: METHODS });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problems.join(" ")).toMatch(/não encontrado no estoque do Mercado Phone/);
    expect(r.problems.join(" ")).toMatch(/Crediário próprio.*sem correspondência/);
  });
  it("crediário entra quando há forma configurada (MERCADO_PHONE_PAYMENT_MAP)", () => {
    expect(resolvePaymentMethod("crediario", METHODS)).toBeNull();
    expect(resolvePaymentMethod("crediario", METHODS, { crediario: 46504 })).toBe(46504);
    const r = buildSalePayload({ ...SALE, payments: [{ method: "pix", amount: 1000, installments: null }, { method: "crediario", amount: 2700, installments: 10 }] }, { stock: STOCK, methods: METHODS, overrides: { crediario: 46504 } });
    expect(r.ok && r.payload.pagamentos[1]).toEqual({ formaPagamentoId: 46504, valor: 2700, parcela: 10 });
  });
  it("cliente do Mercado Phone vai em clienteId quando encontrado", () => {
    const r = buildSalePayload(SALE, { stock: STOCK, methods: METHODS, clienteId: 77 });
    expect(r.ok && r.payload.clienteId).toBe(77);
  });
  it("produto por quantidade só entra com o mesmo SKU do Mercado Phone", () => {
    const sale = { ...SALE, total: 4800, discount: 0, tradeInValue: 0, products: [{ accessoryId: "a1", sku: "CAPA-15", name: "Capa", quantity: 2, unitPrice: 50 }], payments: [{ method: "pix" as const, amount: 4800, installments: null }] };
    const r = buildSalePayload({ ...sale, total: 4900, payments: [{ method: "pix", amount: 4900, installments: null }] }, { stock: STOCK, methods: METHODS });
    expect(r.ok && r.payload.itens[1]).toMatchObject({ produtoId: 555, quantidade: 2, valorUnitario: 50, valorTotal: 100 });
    const bad = buildSalePayload({ ...sale, products: [{ ...sale.products[0]!, sku: null }] }, { stock: STOCK, methods: METHODS });
    expect(!bad.ok && bad.problems[0]).toMatch(/sem vínculo/);
  });
  it("desconto distribuído em centavos sem perder valor", () => {
    expect(distributeDiscount([100000, 50000], 1001)).toEqual([667, 334]);
    expect(distributeDiscount([100], 0)).toEqual([0]);
    expect(distributeDiscount([100000, 50000, 0], 1001)).toEqual([667, 334, 0]);
  });
  it("validação antes de finalizar", () => {
    const r = checkDevices([{ ...STOCK[0]!, quantidade: 0 }], [{ deviceId: "d1", imei1: "355901946895257", imei2: null, label: "iPhone" }, { deviceId: "d2", imei1: "351111111111111", imei2: null, label: "Outro" }]);
    expect(r.map((x) => x.problem)).toEqual(["sem saldo no estoque do Mercado Phone", "não encontrado no estoque do Mercado Phone pelo IMEI"]);
  });
  it("data no fuso de São Paulo e marca para conferência", () => {
    expect(mpDate("2026-11-29T01:10:00Z")).toBe("2026-11-28 22:10");
    expect(findRemoteByMarker([{ id: 1, observacao: "x" }, { id: 9, observacao: `Venda nº 23 ${saleMarker("abc")}` }], "abc")).toBe(9);
  });
});

// ---- sincronização: um lançamento por venda --------------------------------------------------
function memRepo(): SyncRepo & { rows: Map<string, SyncRow> } {
  const rows = new Map<string, SyncRow>();
  const now = () => new Date().toISOString();
  return {
    rows,
    async ensure(id, store) { if (!rows.has(id)) rows.set(id, { sale_id: id, store_id: store, status: "pendente", remote_id: null, attempts: 0, last_error: null, payload: null, simulated: false, updated_at: now() }); return { ...rows.get(id)! }; },
    async claim(id, from, staleBefore) { const r = rows.get(id)!; if (from.includes(r.status) || (r.status === "enviando" && r.updated_at < staleBefore)) { r.status = "enviando"; r.updated_at = now(); return { ...r }; } return null; },
    async update(id, patch) { const r = rows.get(id)!; Object.assign(r, patch); return { ...r }; },
  };
}
const okBuild = async () => buildSalePayload(SALE, { stock: STOCK, methods: METHODS });

describe("sincronização da venda", () => {
  it("envio desativado: monta, guarda o que seria enviado e não chama a API", async () => {
    const repo = memRepo(); const post = vi.fn(); const remote = vi.fn();
    const r = await syncSale(SALE.id, "s1", { repo, enabled: false, build: okBuild, post, remoteOfDay: remote });
    expect(r).toMatchObject({ status: "pendente", simulated: true });
    expect(r.payload).toMatchObject({ totalVenda: 4700 });
    expect(post).not.toHaveBeenCalled();
  });
  it("sucesso: guarda o id do Mercado Phone e não envia de novo", async () => {
    const repo = memRepo(); const post = vi.fn(async () => ({ kind: "created" as const, remoteId: 9900001 }));
    const deps = { repo, enabled: true, build: okBuild, post, remoteOfDay: vi.fn() };
    expect(await syncSale(SALE.id, "s1", deps)).toMatchObject({ status: "sincronizada", remote_id: 9900001, attempts: 1 });
    expect(await syncSale(SALE.id, "s1", deps)).toMatchObject({ status: "sincronizada", remote_id: 9900001 });
    expect(post).toHaveBeenCalledTimes(1);
  });
  it("timeout: fica incerta; na nova tentativa confere o remoto e, achando, NÃO reenvia", async () => {
    const repo = memRepo();
    const post = vi.fn().mockResolvedValueOnce({ kind: "uncertain", error: "Sem resposta" });
    const remote = vi.fn(async () => ({ ok: true as const, items: [{ id: 9900002, observacao: `Venda nº 23 ${saleMarker(SALE.id)}` }] }));
    const deps = { repo, enabled: true, build: okBuild, post, remoteOfDay: remote };
    expect(await syncSale(SALE.id, "s1", deps)).toMatchObject({ status: "incerta" });
    expect(await syncSale(SALE.id, "s1", deps)).toMatchObject({ status: "sincronizada", remote_id: 9900002 });
    expect(post).toHaveBeenCalledTimes(1);
    expect(remote).toHaveBeenCalledTimes(1);
  });
  it("timeout sem registro remoto: reenvia uma única vez", async () => {
    const repo = memRepo();
    const post = vi.fn().mockResolvedValueOnce({ kind: "uncertain", error: "Sem resposta" }).mockResolvedValueOnce({ kind: "created", remoteId: 9900003 });
    const deps = { repo, enabled: true, build: okBuild, post, remoteOfDay: vi.fn(async () => ({ ok: true as const, items: [] })) };
    await syncSale(SALE.id, "s1", deps);
    expect(await syncSale(SALE.id, "s1", deps)).toMatchObject({ status: "sincronizada", remote_id: 9900003, attempts: 2 });
    expect(post).toHaveBeenCalledTimes(2);
  });
  it("sem conseguir conferir o remoto, não reenvia", async () => {
    const repo = memRepo();
    const post = vi.fn().mockResolvedValueOnce({ kind: "uncertain", error: "Sem resposta" });
    const deps = { repo, enabled: true, build: okBuild, post, remoteOfDay: vi.fn(async () => ({ ok: false as const, error: "429" })) };
    await syncSale(SALE.id, "s1", deps);
    expect(await syncSale(SALE.id, "s1", deps)).toMatchObject({ status: "incerta" });
    expect(post).toHaveBeenCalledTimes(1);
  });
  it("duas finalizações simultâneas geram um único envio", async () => {
    const repo = memRepo();
    let release!: () => void;
    const post = vi.fn(() => new Promise<{ kind: "created"; remoteId: number }>((res) => { release = () => res({ kind: "created", remoteId: 9900004 }); }));
    const deps = { repo, enabled: true, build: okBuild, post, remoteOfDay: vi.fn() };
    const a = syncSale(SALE.id, "s1", deps);
    await new Promise((r) => setTimeout(r, 0));
    const b = await syncSale(SALE.id, "s1", deps);
    expect(b.status).toBe("enviando");
    release(); await a;
    expect(post).toHaveBeenCalledTimes(1);
  });
  it("erro de validação ou chave somente leitura: fica 'erro' com a mensagem", async () => {
    const repo = memRepo();
    const post = vi.fn(async () => ({ kind: "rejected" as const, status: 403, error: "A chave do Mercado Phone não permite registrar vendas (pode ser somente leitura)." }));
    expect(await syncSale(SALE.id, "s1", { repo, enabled: true, build: okBuild, post, remoteOfDay: vi.fn() })).toMatchObject({ status: "erro", last_error: expect.stringMatching(/somente leitura/) });
  });
});

describe("POST de venda (rede simulada)", () => {
  beforeEach(() => { _resetMpCooldown(); vi.stubEnv("MERCADO_PHONE_API_KEY", "mpk_teste"); });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  it("desativado por padrão: nem chama a rede", async () => {
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    await expect(mpPostSale({})).rejects.toThrow(/desativado/);
    expect(f).not.toHaveBeenCalled();
  });
  it("201 devolve o id; tempo esgotado vira 'incerto'; 403 vira recusa", async () => {
    vi.stubEnv("MERCADO_PHONE_SALES_ENABLED", "true");
    const calls: RequestInit[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: URL, init: RequestInit) => { calls.push(init); return new Response(JSON.stringify({ id: 123, message: "ok" }), { status: 201 }); }));
    expect(await mpPostSale({ a: 1 })).toEqual({ kind: "created", remoteId: 123 });
    expect(calls[0]!.method).toBe("POST");
    expect((calls[0]!.headers as Record<string, string>)["X-API-Key"]).toBe("mpk_teste");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new DOMException("timeout", "TimeoutError"); }));
    expect((await mpPostSale({})).kind).toBe("uncertain");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "read-only key" }), { status: 403 })));
    const r = await mpPostSale({});
    expect(r).toMatchObject({ kind: "rejected", status: 403 });
    expect(JSON.stringify(r)).not.toContain("mpk_teste");
  });
});
