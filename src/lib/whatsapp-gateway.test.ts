import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gw, inspectToken } from "./whatsapp-gateway.server";
import { resolveGraphPath, wabaIdsFromDebugToken } from "./whatsapp-meta";

const calls: string[] = [];
function mockMeta(routes: Record<string, unknown>, errors: Record<string, { status: number; body: unknown }> = {}) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    calls.push(url);
    const err = Object.keys(errors).find((k) => url.includes(k));
    if (err) return new Response(JSON.stringify(errors[err]!.body), { status: errors[err]!.status });
    const key = Object.keys(routes).find((k) => url.includes(k));
    return new Response(JSON.stringify(key ? routes[key] : { error: { message: "rota não simulada" } }), { status: key ? 200 : 404 });
  }));
}

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "token-de-teste");
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "111TESTE");      // número de teste configurado na Netlify
  vi.stubEnv("WHATSAPP_BUSINESS_ACCOUNT_ID", "222TESTE");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("envio pelo número da loja", () => {
  it("usa o phone_number_id da conexão da loja, não o padrão da Netlify", async () => {
    mockMeta({ "/messages": { messages: [{ id: "wamid.X" }] } });
    await gw("/messages", { method: "POST", body: "{}" }, { phoneNumberId: "106912692457364" });
    expect(calls[0]).toMatch(/\/106912692457364\/messages$/);
    expect(calls[0]).not.toContain("111TESTE");
  });
  it("modelos usam a conta (WABA) da loja", async () => {
    mockMeta({ "/message_templates": { data: [] } });
    await gw("/message_templates?limit=1", {}, { phoneNumberId: "106912692457364", businessAccountId: "114339968376746" });
    expect(calls[0]).toContain("/114339968376746/message_templates");
  });
  it("sem número da loja nem padrão, recusa com mensagem clara", () => {
    expect(() => resolveGraphPath("/messages", {})).toThrow(/vincule um número/);
  });
});

describe("acesso do token", () => {
  it("lê contas, números e assinatura do app sem expor o token na resposta", async () => {
    mockMeta({
      "/debug_token": { data: { app_id: "APP1", is_valid: true, expires_at: 0, granular_scopes: [
        { scope: "whatsapp_business_management", target_ids: ["114339968376746", "222TESTE"] },
        { scope: "whatsapp_business_messaging", target_ids: ["114339968376746", "222TESTE"] }] } },
      "/114339968376746/phone_numbers": { data: [{ id: "106912692457364", display_phone_number: "+55 31 9208-4578", verified_name: "Delucca", is_on_biz_app: true, platform_type: "CLOUD_API" }] },
      "/114339968376746/subscribed_apps": { data: [{ whatsapp_business_api_data: { id: "LOVABLE", name: "Lovable" } }, { whatsapp_business_api_data: { id: "APP1", name: "Gestão MLI" } }] },
      "/222TESTE/phone_numbers": { data: [{ id: "111TESTE", display_phone_number: "+1 555 0100", verified_name: "Test Number" }] },
      "/222TESTE/subscribed_apps": { data: [] },
    });
    const r = await inspectToken();
    expect(r.valid).toBe(true);
    const delucca = r.accounts.find((a) => a.wabaId === "114339968376746")!;
    expect(delucca.numbers[0]).toMatchObject({ id: "106912692457364", coexistence: true });
    expect(delucca.appSubscribed).toBe(true);
    expect(delucca.subscribedApps).toEqual(["Lovable", "Gestão MLI"]);
    expect(r.accounts.find((a) => a.wabaId === "222TESTE")!.appSubscribed).toBe(false);
    expect(JSON.stringify(r)).not.toContain("token-de-teste");
  });
  it("interpreta escopos do debug_token", () => {
    expect(wabaIdsFromDebugToken({ data: { is_valid: true, granular_scopes: [{ scope: "whatsapp_business_messaging", target_ids: ["9"] }] } }))
      .toEqual({ messaging: ["9"], management: [], expiresAt: null, valid: true });
    expect(wabaIdsFromDebugToken(null).valid).toBe(false);
  });
});

describe("consulta direta de uma conta fora das permissões listadas", () => {
  const onlyTest = { data: { app_id: "APP1", is_valid: true, granular_scopes: [
    { scope: "whatsapp_business_management", target_ids: ["2026151084737030"] },
    { scope: "whatsapp_business_messaging", target_ids: ["2026151084737030"] }] } };

  it("se a Meta mostra o número da Delucca, ele entra na lista do seletor", async () => {
    mockMeta({
      "/debug_token": onlyTest,
      "/2026151084737030/phone_numbers": { data: [] }, "/2026151084737030/subscribed_apps": { data: [] },
      "/114339968376746/phone_numbers": { data: [{ id: "106912692457364", display_phone_number: "+55 31 9208-4578", verified_name: "Delucca", is_on_biz_app: true }] },
      "/114339968376746/subscribed_apps": { data: [{ whatsapp_business_api_data: { id: "LOVABLE", name: "Lovable" } }] },
    });
    const r = await inspectToken(["114339968376746"]);
    const d = r.accounts.find((a) => a.wabaId === "114339968376746")!;
    expect(d.source).toBe("consultada");
    expect(d.numbers.map((n) => n.id)).toEqual(["106912692457364"]);
    expect(d.appSubscribed).toBe(false); // só o Lovable assinado: falta assinar o app Gestão MLI
  });

  it("se a Meta nega, devolve o erro exato e nenhum número", async () => {
    const denied = { status: 403, body: { error: { message: "(#200) Permissions error", code: 200 } } };
    mockMeta({ "/debug_token": onlyTest, "/2026151084737030/": { data: [] } },
      { "/114339968376746/phone_numbers": denied, "/114339968376746/subscribed_apps": denied });
    const r = await inspectToken(["114339968376746"]);
    const d = r.accounts.find((a) => a.wabaId === "114339968376746")!;
    expect(d.numbers).toEqual([]);
    expect(d.error).toContain("(#200) Permissions error");
    expect(d.appSubscribed).toBeNull();
  });

  it("aceita contas configuradas em WHATSAPP_BUSINESS_ACCOUNT_IDS e ignora valores inválidos", async () => {
    vi.stubEnv("WHATSAPP_BUSINESS_ACCOUNT_IDS", "114339968376746, abc");
    mockMeta({ "/debug_token": onlyTest, "/phone_numbers": { data: [] }, "/subscribed_apps": { data: [] } });
    const r = await inspectToken();
    expect(r.accounts.map((a) => [a.wabaId, a.source])).toEqual(expect.arrayContaining([["114339968376746", "configurada"], ["2026151084737030", "token"]]));
    expect(r.accounts.some((a) => a.wabaId === "abc")).toBe(false);
  });
});
