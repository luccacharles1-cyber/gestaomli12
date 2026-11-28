import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mpGet, redact, safeInventoryItem } from "./mercado-phone.server";

const calls: { url: string; init: RequestInit }[] = [];
beforeEach(() => { calls.length = 0; vi.stubEnv("MERCADO_PHONE_API_KEY", "mpk_segredo_de_teste"); });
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
    expect(it).toMatchObject({ id: 1, nome: "iPhone 15", imei: "35", valorVenda: 5000 });
    expect(JSON.stringify(it)).not.toMatch(/valorCusto|fornecedor|clienteId|3900/);
  });
});
