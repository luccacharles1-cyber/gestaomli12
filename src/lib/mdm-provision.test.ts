import { beforeEach, describe, expect, it, vi } from "vitest";

// Banco e NinjaOne simulados: nenhuma organização real é criada. As regras do banco têm teste próprio (scripts/testes/mdm-organizacao.sql).
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ claim: {} as Row, done: "ativa" as unknown, calls: [] as Array<[string, Row]> }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (fn: string, a: Row) => {
      state.calls.push([fn, a]);
      if (fn === "mdm_org_claim") return { data: state.claim, error: null };
      if (fn === "mdm_org_done") return { data: state.done, error: null };
      if (fn === "mdm_provision") return { data: "ativa", error: null };
      return { data: null, error: null };
    },
  },
}));
import { _resetNinjaToken } from "./ninjaone.server";
import { orgMarker, provisionSubscription } from "./mdm-provision.server";

const STORE = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";
const ENV = { NINJAONE_BASE_URL: "https://app.ninjarmm.com", NINJAONE_CLIENT_ID: "id", NINJAONE_CLIENT_SECRET: "segredo" };
const DELUCCA = { id: 1, name: "Internal Infrastructure", description: null };

/** NinjaOne simulada: lista de organizações e resposta da criação. */
function ninja(orgs: Row[], create: (body: Row, url: URL) => Response | null = () => Response.json({ id: 77, name: "x" })) {
  const http: Array<{ m: string; url: URL; body: Row | null; scope?: string }> = [];
  const f = async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const m = init.method ?? "GET";
    if (url.pathname === "/ws/oauth/token") {
      http.push({ m, url, body: null, scope: new URLSearchParams(String(init.body)).get("scope") ?? "" });
      return Response.json({ access_token: "t", expires_in: 3600 });
    }
    const body = init.body ? (JSON.parse(String(init.body)) as Row) : null;
    http.push({ m, url, body });
    if (m === "GET" && url.pathname === "/v2/organizations") return Response.json(url.searchParams.get("after") ? [] : orgs);
    if (m === "POST" && url.pathname === "/v2/organizations") {
      const r = create(body!, url);
      if (!r) throw new TypeError("rede");
      return r;
    }
    return new Response(null, { status: 404 });
  };
  return { http, f: f as unknown as typeof fetch, posts: () => http.filter((h) => h.m === "POST" && h.url.pathname === "/v2/organizations") };
}
const fn = (name: string) => state.calls.filter(([f]) => f === name);

beforeEach(() => {
  _resetNinjaToken();
  state.calls = [];
  state.done = "ativa";
  state.claim = { action: "criar", store_id: STORE, store_name: "Loja Teste", protected: [1] };
});

describe("ativação depois do pagamento: organização exclusiva na NinjaOne", () => {
  it("sem organização da loja: cria uma, com a marca da loja, e ativa", async () => {
    const n = ninja([DELUCCA]);
    expect(await provisionSubscription("s1", { env: ENV, fetch: n.f })).toBe("ativa");
    expect(n.posts()).toHaveLength(1);
    expect(n.posts()[0]!.body).toEqual({ name: "Loja Teste · Gestão MLI", description: expect.stringContaining(orgMarker(STORE)) });
    expect(n.http.find((h) => h.scope === "monitoring management")).toBeTruthy(); // criar exige o escopo de gerenciamento
    expect(fn("mdm_org_done")[0]![1]).toEqual({ _subscription_id: "s1", _organization_id: 77 });
  });

  it("organização da loja já existe (tentativa anterior): reaproveita, não cria outra", async () => {
    const n = ninja([DELUCCA, { id: 50, name: "Loja Teste · Gestão MLI", description: `x ${orgMarker(STORE)}` }]);
    expect(await provisionSubscription("s1", { env: ENV, fetch: n.f })).toBe("ativa");
    expect(n.posts()).toHaveLength(0);
    expect(fn("mdm_org_done")[0]![1]).toMatchObject({ _organization_id: 50 });
  });

  it("nunca usa a DELUCCA, nem quando a marca aparece nela", async () => {
    const n = ninja([{ ...DELUCCA, description: orgMarker(STORE) }]);
    expect(await provisionSubscription("s1", { env: ENV, fetch: n.f })).toBe("falha");
    expect(n.posts()).toHaveLength(0);
    expect(fn("mdm_org_done")).toEqual([]);
    expect(fn("mdm_org_fail")[0]![1]).toMatchObject({ _detail: expect.stringMatching(/cortesia ou a outra loja/) });
  });

  it("organização de outra loja não é reaproveitada pelo nome", async () => {
    const n = ninja([{ id: 60, name: "Loja Teste · Gestão MLI", description: orgMarker(OTHER) }]);
    await provisionSubscription("s1", { env: ENV, fetch: n.f });
    expect(n.posts()).toHaveLength(1);
    expect(fn("mdm_org_done")[0]![1]).toMatchObject({ _organization_id: 77 });
  });

  it("NinjaOne devolve uma organização proibida: recusa", async () => {
    const n = ninja([], () => Response.json({ id: 1 }));
    expect(await provisionSubscription("s1", { env: ENV, fetch: n.f })).toBe("falha");
    expect(fn("mdm_org_done")).toEqual([]);
  });

  it("modelo apontando para a DELUCCA: recusa antes de criar", async () => {
    const n = ninja([]);
    expect(await provisionSubscription("s1", { env: { ...ENV, NINJAONE_TEMPLATE_ORG_ID: "1" }, fetch: n.f })).toBe("falha");
    expect(n.posts()).toHaveLength(0);
  });

  it("modelo válido vai como templateOrganizationId", async () => {
    const n = ninja([]);
    await provisionSubscription("s1", { env: { ...ENV, NINJAONE_TEMPLATE_ORG_ID: "9" }, fetch: n.f });
    expect(n.posts()[0]!.url.searchParams.get("templateOrganizationId")).toBe("9");
  });

  it("sem resposta ao criar: registra falha; a tentativa seguinte acha pela marca e não duplica", async () => {
    let created = false;
    const orgs: Row[] = [DELUCCA];
    const n = ninja(orgs, () => { created = true; orgs.push({ id: 80, name: "x", description: orgMarker(STORE) }); return null; });
    expect(await provisionSubscription("s1", { env: ENV, fetch: n.f })).toBe("falha");
    expect(created).toBe(true);
    expect(fn("mdm_org_fail")).toHaveLength(1);
    expect(await provisionSubscription("s1", { env: ENV, fetch: n.f })).toBe("ativa");
    expect(n.posts()).toHaveLength(1);
    expect(fn("mdm_org_done")[0]![1]).toMatchObject({ _organization_id: 80 });
  });

  it("criação sem id na resposta: procura pela marca", async () => {
    const orgs: Row[] = [];
    const n = ninja(orgs, () => { orgs.push({ id: 81, name: "x", description: orgMarker(STORE) }); return Response.json({}); });
    expect(await provisionSubscription("s1", { env: ENV, fetch: n.f })).toBe("ativa");
    expect(fn("mdm_org_done")[0]![1]).toMatchObject({ _organization_id: 81 });
  });

  it("duas organizações com a marca: não escolhe nenhuma", async () => {
    const n = ninja([{ id: 50, name: "a", description: orgMarker(STORE) }, { id: 51, name: "b", description: orgMarker(STORE) }]);
    expect(await provisionSubscription("s1", { env: ENV, fetch: n.f })).toBe("falha");
    expect(fn("mdm_org_done")).toEqual([]);
  });

  it("sem escopo de gerenciamento: falha registrada, sem ativar", async () => {
    const n = ninja([], () => new Response(null, { status: 403 }));
    expect(await provisionSubscription("s1", { env: ENV, fetch: n.f })).toBe("falha");
    expect(fn("mdm_org_fail")[0]![1]).toMatchObject({ _detail: expect.stringMatching(/Gerenciamento/) });
  });

  it("NinjaOne não configurada: fica registrada como falha, sem chamar nada", async () => {
    const n = ninja([]);
    expect(await provisionSubscription("s1", { env: {}, fetch: n.f })).toBe("falha");
    expect(n.http).toEqual([]);
    expect(fn("mdm_org_fail")[0]![1]).toMatchObject({ _detail: expect.stringMatching(/não configurada/) });
  });

  it("outra execução em andamento, loja da cortesia ou nada a fazer: não chama a NinjaOne", async () => {
    const n = ninja([]);
    for (const [action, out] of [["ocupado", "em_andamento"], ["manual", "manual"], ["nada", "nada"]] as const) {
      state.claim = { action };
      expect(await provisionSubscription("s1", { env: ENV, fetch: n.f })).toBe(out);
    }
    expect(n.http).toEqual([]);
  });

  it("organização já vinculada à mão: só ativa", async () => {
    state.claim = { action: "ativar" };
    const n = ninja([]);
    expect(await provisionSubscription("s1", { env: ENV, fetch: n.f })).toBe("ativa");
    expect(n.http).toEqual([]);
    expect(fn("mdm_provision")).toHaveLength(1);
  });

  it("a falha registrada não leva segredo", async () => {
    const n = ninja([], () => new Response(null, { status: 500 }));
    await provisionSubscription("s1", { env: ENV, fetch: n.f });
    expect(JSON.stringify(fn("mdm_org_fail"))).not.toMatch(/segredo|Bearer/);
  });
});
