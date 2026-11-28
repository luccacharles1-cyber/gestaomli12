import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _clearMpCache, _resetMpCooldown, inventoryAll, mapInventoryItem, moneyOrNull, mpGet, redact, retryAfterSeconds, safeInventoryItem, withoutCost } from "./mercado-phone.server";

const calls: { url: string; init: RequestInit }[] = [];
beforeEach(() => { calls.length = 0; _resetMpCooldown(); _clearMpCache(); vi.stubEnv("MERCADO_PHONE_API_KEY", "mpk_segredo_de_teste"); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
const mock = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async (url: URL, init: RequestInit) => { calls.push({ url: String(url), init }); return new Response(JSON.stringify(body), { status }); }));

describe("Mercado Phone (somente leitura)", () => {
  it("envia a chave só no cabeçalho X-API-Key, nunca na URL", async () => {
    mock(200, { total: 0, items: [], page: 1, limit: 5 });
    const r = await mpGet("/api/v1/inventory", { page: 1, limit: 5 }, { unitId: "2135" });
    expect(r.ok).toBe(true);
    expect(calls[0]!.url).toBe("https://platform.mercadophone.tech/api/v1/inventory?page=1&limit=5");
    expect(calls[0]!.url).not.toContain("mpk_");
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h["X-API-Key"]).toBe("mpk_segredo_de_teste");
    expect(h["X-Unit-Id"]).toBe("2135");
    expect(calls[0]!.init.method).toBe("GET");
  });
  it("recusa qualquer escrita antes de chamar a API", async () => {
    mock(200, {});
    await expect(mpGet("/api/v1/inventory", {}, { method: "POST" })).rejects.toThrow(/somente leitura/);
    expect(calls).toHaveLength(0);
  });
  it("erros não expõem a chave", async () => {
    mock(401, { detail: "chave mpk_segredo_de_teste inválida" });
    const r = await mpGet("/api/v1/stores");
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("segredo");
    expect(redact("x mpk_abc123 y")).toBe("x mpk_*** y");
  });
  it("sem chave no servidor, falha com mensagem clara", async () => {
    vi.stubEnv("MERCADO_PHONE_API_KEY", "");
    await expect(mpGet("/api/v1/stores")).rejects.toThrow(/MERCADO_PHONE_API_KEY/);
  });
  it("remove custo, fornecedor e cliente do item", () => {
    const it = safeInventoryItem({ id: 1, nome: "iPhone 15", imei: "35", valorVenda: 5000, valorCusto: 3900, fornecedorNome: "X", clienteId: 9 });
    expect(it).toMatchObject({ id: 1, nome: "iPhone 15", imei: "35", precoVenda: 5000 });
    expect(JSON.stringify(it)).not.toMatch(/valorCusto|custo|fornecedor|clienteId|3900/);
  });
});

describe("paginação e limite (429)", () => {
  const pages = (total: number, per = 300) => vi.stubGlobal("fetch", vi.fn(async (url: URL, init: RequestInit) => {
    calls.push({ url: String(url), init });
    const u = new URL(String(url)); const page = Number(u.searchParams.get("page"));
    const items = Array.from({ length: Math.max(0, Math.min(per, total - (page - 1) * per)) }, (_, k) => ({ id: (page - 1) * per + k, valorCusto: 1 }));
    return new Response(JSON.stringify({ total, page, limit: per, items }), { status: 200 });
  }));
  it("lê todas as páginas até o total informado", async () => {
    pages(1171);
    const r = await inventoryAll({ zeroed: true });
    expect(r).toMatchObject({ total: 1171, complete: true, requests: 4 });
    expect(r.items).toHaveLength(1171);
    expect(calls.every((c) => c.url.includes("zero_or_negative_stock=true") && c.url.includes("limit=300"))).toBe(true);
  });
  it("guarda por 60 s: abrir a tela de novo não chama a API", async () => {
    pages(129);
    await inventoryAll(); const again = await inventoryAll();
    expect(again.cached).toBe(true);
    expect(calls).toHaveLength(1);
  });
  it("após 429, respeita o Retry-After sem chamar a API de novo", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: URL, init: RequestInit) => { calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ detail: "Limite de uso atingido — aguarde 12s e tente de novo." }), { status: 429, headers: { "Retry-After": "29" } }); }));
    const first = await inventoryAll();
    expect(first).toMatchObject({ complete: false, retryAfter: 29 });
    expect(first.error).toContain("aguarde 12s");
    const second = await inventoryAll({ fresh: true });
    expect(second.retryAfter).toBeGreaterThan(0);
    expect(calls).toHaveLength(1);
  });
  it("lê o tempo de espera do cabeçalho ou do texto", () => {
    expect(retryAfterSeconds("29", "")).toBe(29);
    expect(retryAfterSeconds(null, "Limite de uso atingido — aguarde 12s e tente de novo.")).toBe(12);
    expect(retryAfterSeconds(null, "")).toBe(30);
  });
});

describe("preço de venda e custo", () => {
  it("usa valorVenda como preço de venda em reais; 0 ou vazio = indisponível", () => {
    expect(mapInventoryItem({ valorVenda: 4800 }).precoVenda).toBe(4800);
    expect(mapInventoryItem({ valorVenda: "4.450,90" }).precoVenda).toBe(4450.9);
    expect(mapInventoryItem({ valorVenda: 0 }).precoVenda).toBeNull();
    expect(mapInventoryItem({ valorVenda: null }).precoVenda).toBeNull();
    expect(moneyOrNull("abc")).toBeNull();
  });
  it("mantém custo separado do preço e o remove para quem não pode ver", () => {
    const full = mapInventoryItem({ valorVenda: 4800, valorCusto: 3900 });
    expect(full).toMatchObject({ precoVenda: 4800, custo: 3900 });
    const pub = withoutCost(full);
    expect("custo" in pub).toBe(false);
    expect(JSON.stringify(pub)).not.toContain("3900");
  });
});
