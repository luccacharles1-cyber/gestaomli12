import { beforeEach, describe, expect, it, vi } from "vitest";
import { NinjaError, _resetNinjaToken, ninjaConfig, ninjaFindPhone, ninjaIosPolicies, ninjaOrganizationDevices, ninjaOrganizations, ninjaSetDevicePolicy, ninjaToken } from "./ninjaone.server";

const cfg = { baseUrl: "https://us2.ninjarmm.com", clientId: "cid", clientSecret: "segredo-teste" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Call = { url: string; init?: RequestInit | undefined };
function fake(handler: (c: Call, n: number) => Response) {
  const calls: Call[] = [];
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const c = { url: String(input), init };
    calls.push(c);
    return handler(c, calls.length);
  }) as unknown as typeof fetch;
  return { f, calls };
}
const isToken = (c: Call) => c.url.endsWith("/ws/oauth/token");

beforeEach(() => _resetNinjaToken());

describe("ninjaConfig", () => {
  it("fica não configurada sem os três valores", () => {
    expect(ninjaConfig({ NINJAONE_BASE_URL: "https://us2.ninjarmm.com", NINJAONE_CLIENT_ID: "x" })).toBeNull();
  });
  it("aceita só HTTPS de domínio da NinjaOne (segredo nunca vai a outro endereço)", () => {
    const env = { NINJAONE_CLIENT_ID: "a", NINJAONE_CLIENT_SECRET: "b" };
    expect(ninjaConfig({ ...env, NINJAONE_BASE_URL: "https://us2.ninjarmm.com/" })?.baseUrl).toBe("https://us2.ninjarmm.com");
    expect(() => ninjaConfig({ ...env, NINJAONE_BASE_URL: "http://us2.ninjarmm.com" })).toThrow(NinjaError);
    expect(() => ninjaConfig({ ...env, NINJAONE_BASE_URL: "https://ninjarmm.com.evil.io" })).toThrow(NinjaError);
  });
});

describe("token OAuth (client credentials)", () => {
  it("pede com escopo monitoring e reaproveita até perto do vencimento", async () => {
    const { f, calls } = fake(() => json({ access_token: "tok-1", expires_in: 3600, token_type: "bearer" }));
    expect(await ninjaToken(cfg, f)).toBe("tok-1");
    expect(await ninjaToken(cfg, f)).toBe("tok-1");
    expect(calls).toHaveLength(1);
    const body = new URLSearchParams(String(calls[0]!.init?.body));
    expect(body.get("grant_type")).toBe("client_credentials");
    expect(body.get("scope")).toBe("monitoring");
    expect(calls[0]!.init?.method).toBe("POST");
  });
  it("renova quando faltam menos de 60 s", async () => {
    let n = 0;
    const { f, calls } = fake(() => json({ access_token: `tok-${++n}`, expires_in: 30 }));
    expect(await ninjaToken(cfg, f)).toBe("tok-1");
    expect(await ninjaToken(cfg, f)).toBe("tok-2");
    expect(calls).toHaveLength(2);
  });
  it("chamadas simultâneas compartilham uma emissão", async () => {
    const { f, calls } = fake(() => json({ access_token: "tok", expires_in: 3600 }));
    await Promise.all([ninjaToken(cfg, f), ninjaToken(cfg, f), ninjaToken(cfg, f)]);
    expect(calls).toHaveLength(1);
  });
  it("credencial recusada vira mensagem clara, sem expor o segredo", async () => {
    const { f } = fake(() => json({ error: "invalid_client" }, 401));
    const err = (await ninjaToken(cfg, f).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(NinjaError);
    expect(err.message).toMatch(/recusou as credenciais/);
    expect(err.message).not.toContain("segredo-teste");
  });
});

describe("leitura", () => {
  it("lista organizações paginando por after = último id", async () => {
    const pageA = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, name: `Org ${i + 1}` }));
    const { f, calls } = fake((c) => {
      if (isToken(c)) return json({ access_token: "t", expires_in: 3600 });
      const u = new URL(c.url);
      expect(u.pathname).toBe("/v2/organizations");
      return json(u.searchParams.get("after") === "200" ? [{ id: 201, name: "Loja", description: "principal" }] : pageA);
    });
    const orgs = await ninjaOrganizations(cfg, f);
    expect(orgs).toHaveLength(201);
    expect(orgs.find((o) => o.id === 201)).toEqual({ id: 201, name: "Loja", description: "principal" });
    const api = calls.filter((c) => !isToken(c));
    expect(api).toHaveLength(2);
    expect((api[0]!.init?.headers as Record<string, string>)["Authorization"]).toBe("Bearer t");
  });
  it("lê dispositivos da organização e converte datas (segundos) sem campos extras", async () => {
    const { f, calls } = fake((c) =>
      isToken(c)
        ? json({ access_token: "t", expires_in: 3600 })
        : json([{ id: 7, displayName: "iPhone da loja", systemName: "iPhone", nodeClass: "APPLE_IOS", offline: false, approvalStatus: "APPROVED", lastContact: 1798300000.5, userData: { segredo: 1 } }]),
    );
    const d = await ninjaOrganizationDevices(cfg, 42, f);
    expect(new URL(calls[1]!.url).pathname).toBe("/v2/organization/42/devices");
    expect(d).toEqual([{ id: 7, name: "iPhone da loja", systemName: "iPhone", nodeClass: "APPLE_IOS", offline: false, approvalStatus: "APPROVED", lastContact: new Date(1798300000500).toISOString(), created: null }]);
    expect(JSON.stringify(d)).not.toContain("segredo");
  });
  it("401 na API emite novo token uma única vez", async () => {
    let tokens = 0;
    let apiCalls = 0;
    const { f } = fake((c) => {
      if (isToken(c)) return json({ access_token: `t${++tokens}`, expires_in: 3600 });
      apiCalls++;
      return apiCalls === 1 ? json({}, 401) : json([]);
    });
    expect(await ninjaOrganizations(cfg, f)).toEqual([]);
    expect(tokens).toBe(2);
  });
  it("traduz 403 e 429", async () => {
    const forbid = fake((c) => (isToken(c) ? json({ access_token: "t", expires_in: 3600 }) : json({}, 403)));
    await expect(ninjaOrganizations(cfg, forbid.f)).rejects.toThrow(/escopo Monitoramento/);
    _resetNinjaToken();
    const limit = fake((c) => (isToken(c) ? json({ access_token: "t", expires_in: 3600 }) : json({}, 429)));
    await expect(ninjaOrganizations(cfg, limit.f)).rejects.toThrow(/Limite de consultas/);
  });
  it("recusa organização inválida sem chamar a API", async () => {
    const { f, calls } = fake(() => json([]));
    await expect(ninjaOrganizationDevices(cfg, -1, f)).rejects.toThrow(NinjaError);
    expect(calls).toHaveLength(0);
  });
});

describe("políticas de iPhone", () => {
  it("lista só as de iOS, com GET", async () => {
    const { f, calls } = fake((c) => isToken(c) ? json({ access_token: "t", expires_in: 3600 })
      : json([{ id: 2, name: "Z iPhone", nodeClass: "APPLE_IOS" }, { id: 3, name: "PC", nodeClass: "WINDOWS_WORKSTATION" }, { id: 1, name: "Loja", nodeClass: "APPLE_IOS" }]));
    expect(await ninjaIosPolicies(cfg, f)).toEqual([{ id: 1, name: "Loja" }, { id: 2, name: "Z iPhone" }]);
    const c = calls.find((x) => !isToken(x))!;
    expect(new URL(c.url).pathname).toBe("/v2/policies");
    expect(c.init?.method ?? "GET").toBe("GET");
  });
  it("resposta que não é lista vira erro claro", async () => {
    const { f } = fake((c) => (isToken(c) ? json({ access_token: "t", expires_in: 3600 }) : json({ x: 1 })));
    await expect(ninjaIosPolicies(cfg, f)).rejects.toThrow(/inesperada/);
  });
});

describe("bloqueio por troca de política", () => {
  const tok = () => json({ access_token: "t", expires_in: 3600 });
  const phone = (o: object) => ({ id: 7, organizationId: 1, nodeClass: "APPLE_IOS", policyId: 30, system: { serialNumber: "ABC123" }, ...o });
  const find = (rows: unknown[]) => ninjaFindPhone(cfg, 1, "abc 123", fake((c) => (isToken(c) ? tok() : json(rows))).f);

  it("acha só o iPhone da organização com o mesmo número de série", async () => {
    expect(await find([phone({ id: 5, organizationId: 2 }), phone({ id: 6, nodeClass: "MAC" }), phone({ id: 8, system: { serialNumber: "ABC1234" } }), phone({})]))
      .toEqual({ id: 7, organizationId: 1, policyId: 30 });
  });
  it("nenhum ou mais de um aparelho recusa", async () => {
    await expect(find([phone({ organizationId: 2 }), phone({ system: undefined })])).rejects.toThrow(/Nenhum iPhone/);
    await expect(find([phone({}), phone({ id: 9 })])).rejects.toThrow(/mais de um/);
  });
  it("envia só a política, com o escopo de gerenciamento", async () => {
    const { f, calls } = fake((c) => (isToken(c) ? tok() : new Response(null, { status: 204 })));
    await ninjaSetDevicePolicy(cfg, 7, 40, f);
    expect(new URLSearchParams(String(calls[0]!.init?.body)).get("scope")).toBe("monitoring management");
    expect(new URL(calls[1]!.url).pathname).toBe("/v2/device/7");
    expect(calls[1]!.init?.method).toBe("PATCH");
    expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({ policyId: 40 });
  });
  it("sem o escopo, explica o que liberar e não atrapalha a leitura", async () => {
    const denied = fake(() => json({ error: "invalid_scope" }, 400));
    await expect(ninjaSetDevicePolicy(cfg, 7, 40, denied.f)).rejects.toThrow(/escopo Gerenciamento/);
    const forbid = fake((c) => (isToken(c) ? tok() : json({}, 403)));
    await expect(ninjaSetDevicePolicy(cfg, 7, 40, forbid.f)).rejects.toThrow(/escopo Gerenciamento/);
  });
  it("sem resposta clara, vale o que a NinjaOne mostra", async () => {
    const run = (policyId: number) => ninjaSetDevicePolicy(cfg, 7, 40, fake((c) => {
      if (isToken(c)) return tok();
      if (c.init?.method === "PATCH") throw new Error("timeout");
      return json({ id: 7, policyId });
    }).f);
    await expect(run(40)).resolves.toBeUndefined();
    await expect(run(30)).rejects.toThrow(/não confirmou/);
  });
  it("recusa pela NinjaOne vira erro, sem repetir", async () => {
    const { f, calls } = fake((c) => (isToken(c) ? tok() : json({}, 404)));
    await expect(ninjaSetDevicePolicy(cfg, 7, 40, f)).rejects.toThrow(/HTTP 404/);
    expect(calls.filter((c) => !isToken(c))).toHaveLength(1);
  });
});
