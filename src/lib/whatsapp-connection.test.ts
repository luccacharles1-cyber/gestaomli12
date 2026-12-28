/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { verifyStoreConnection, type ConnectionDeps } from "./whatsapp-connection.server";
import type { TokenReport } from "./whatsapp-gateway.server";

type Conn = Record<string, any> & {
  id: string;
  store_id: string;
  phone_number_id: string;
  status: string;
};
let rows: Conn[];
let rpcCalls: Array<[string, any]>;
const T0 = Date.parse("2026-12-28T12:00:00Z");

/** Banco simulado: só o que verifyStoreConnection usa, com a mesma regra de wa_connection_set_validation (0070). */
function fakeAdmin() {
  return {
    from(table: string) {
      const f: Array<[string, unknown]> = [];
      let patch: Record<string, unknown> | null = null;
      const q: any = {
        select: () => q,
        is: () => q,
        limit: () => Promise.resolve({ data: [], error: null }),
        eq(k: string, v: unknown) {
          f.push([k, v]);
          if (patch) {
            rows
              .filter((r) => f.every(([a, b]) => r[a] === b))
              .forEach((r) => Object.assign(r, patch));
            return Promise.resolve({ error: null });
          }
          return q;
        },
        update(p: Record<string, unknown>) {
          patch = p;
          return q;
        },
        insert(p: Record<string, unknown>) {
          rows.push({ id: `c${rows.length + 1}`, ...p } as Conn);
          return Promise.resolve({ error: null });
        },
        maybeSingle: () =>
          Promise.resolve({
            data:
              table === "whatsapp_connections"
                ? (rows.find((r) => f.every(([a, b]) => r[a] === b)) ?? null)
                : null,
            error: null,
          }),
      };
      return q;
    },
    rpc(name: string, a: any) {
      rpcCalls.push([name, a]);
      if (name !== "wa_connection_set_validation")
        return Promise.resolve({ data: null, error: null });
      const c = rows.find((r) => r.store_id === a._store);
      if (!c) return Promise.resolve({ data: "sem_conexao", error: null });
      if (
        a._status === "conectado" &&
        c["last_event_received_at"] &&
        c["last_event_received_at"] >= a._started
      )
        return Promise.resolve({ data: "evento_novo", error: null });
      Object.assign(c, {
        status: a._status,
        validation: a._result,
        ...(a._status === "conectado"
          ? { validated_at: a._started, last_error: null }
          : { last_error: a._result.message }),
      });
      return Promise.resolve({ data: a._status, error: null });
    },
  };
}
const report = (over: Partial<TokenReport> = {}): TokenReport => ({
  valid: true,
  expiresAt: null,
  wabaIds: ["W1"],
  canSend: ["W1"],
  accounts: [
    {
      wabaId: "W1",
      numbers: [
        {
          id: "111",
          display: "+55 31 9208-4578",
          name: "Loja A",
          wabaId: "W1",
          coexistence: true,
          platform: "CLOUD_API",
        },
      ],
      appSubscribed: true,
      subscribedApps: [],
    },
  ],
  ...over,
});
const res = (json: Record<string, any>, ok = true, status = 200) => ({
  ok,
  status,
  json,
  text: JSON.stringify(json),
});
const phoneOk = res({
  id: "111",
  display_phone_number: "+55 31 9208-4578",
  verified_name: "Loja A",
  account_mode: "LIVE",
  platform_type: "CLOUD_API",
  is_on_biz_app: true,
});
function deps(
  o: { report?: TokenReport; phone?: any; health?: any; throws?: boolean } = {},
): ConnectionDeps & { gw: ReturnType<typeof vi.fn> } {
  const gw = vi.fn(async (path: string) => {
    if (o.throws) throw new Error("rede");
    if (path.includes("health_status"))
      return (
        o.health ??
        res({ id: "111", health_status: { can_send_message: "AVAILABLE", entities: [] } })
      );
    return o.phone ?? phoneOk;
  });
  return {
    admin: fakeAdmin(),
    gw,
    metaError: (r) => `[${r.status}] ${r.json?.["error"]?.["message"] ?? ""}`,
    inspectToken: async () => {
      if (o.throws) throw new Error("rede");
      return o.report ?? report();
    },
    now: () => T0,
  };
}
const linked = (over: Partial<Conn> = {}): Conn => ({
  id: "c1",
  store_id: "A",
  phone_number_id: "111",
  status: "revalidar",
  details: { business_account_id: "W1" },
  last_event: "ACCOUNT_RECONNECTED",
  last_event_received_at: "2026-11-30T17:39:27.000Z",
  ...over,
});

beforeEach(() => {
  rows = [];
  rpcCalls = [];
});

describe("verificar / reconectar o WhatsApp", () => {
  it("reconexão validada na Meta libera os envios e guarda a validação", async () => {
    rows = [linked()];
    const r = await verifyStoreConnection(deps(), { storeId: "A" });
    expect(r).toMatchObject({ status: "conectado", outcome: "ok" });
    expect(rows[0]).toMatchObject({
      status: "conectado",
      last_error: null,
      last_event: "ACCOUNT_RECONNECTED",
    });
    expect(rows[0]!["validated_at"]).toBe(new Date(T0 - 30_000).toISOString());
  });
  it("token inválido não marca como conectado e não lê o número", async () => {
    rows = [linked({ status: "conectado" })];
    const d = deps({ report: report({ valid: false }) });
    const r = await verifyStoreConnection(d, { storeId: "A" });
    expect(r).toMatchObject({ status: "token_invalido", outcome: "falha" });
    expect(r.nextStep).toContain("WHATSAPP_ACCESS_TOKEN");
    expect(rows[0]!.status).toBe("token_invalido");
    expect(d.gw).not.toHaveBeenCalled();
  });
  it("número fora do alcance do token = sem permissão", async () => {
    rows = [linked()];
    const r = await verifyStoreConnection(deps({ report: report({ accounts: [] }) }), {
      storeId: "A",
    });
    expect(r.status).toBe("sem_permissao");
    expect(rows[0]!.status).toBe("sem_permissao");
  });
  it("bloqueio informado pela Meta = restrito", async () => {
    rows = [linked()];
    const health = res({
      health_status: {
        can_send_message: "BLOCKED",
        entities: [{ errors: [{ error_code: 368, error_description: "Restrita" }] }],
      },
    });
    const r = await verifyStoreConnection(deps({ health }), { storeId: "A" });
    expect(r.status).toBe("restrito");
    expect(rows[0]).toMatchObject({ status: "restrito", last_error: "Restrita" });
  });
  it("aviso da Meta durante a verificação prevalece (não vira conectado)", async () => {
    rows = [
      linked({
        last_event: "ACCOUNT_OFFBOARDED",
        status: "desconectado",
        last_event_received_at: new Date(T0 - 1000).toISOString(),
      }),
    ];
    const r = await verifyStoreConnection(deps(), { storeId: "A" });
    expect(r.outcome).toBe("evento_novo");
    expect(rows[0]!.status).toBe("desconectado");
  });
  it("sem resposta da Meta: nada muda", async () => {
    rows = [linked()];
    await expect(verifyStoreConnection(deps({ throws: true }), { storeId: "A" })).rejects.toThrow(
      "não respondeu",
    );
    expect(rows[0]!.status).toBe("revalidar");
    expect(rpcCalls).toEqual([]);
  });
  it("erro não classificado: não conclui e não altera o estado", async () => {
    rows = [linked()];
    const r = await verifyStoreConnection(
      deps({ phone: res({ error: { code: 1, message: "x" } }, false, 500) }),
      { storeId: "A" },
    );
    expect(r.outcome).toBe("inconclusivo");
    expect(rows[0]!.status).toBe("revalidar");
  });
  it("vínculo novo só é criado com a conexão confirmada", async () => {
    let r = await verifyStoreConnection(deps({ report: report({ valid: false }) }), {
      storeId: "A",
      phoneNumberId: "111",
    });
    expect(r.outcome).toBe("nao_vinculado");
    expect(rows).toEqual([]);
    r = await verifyStoreConnection(deps(), { storeId: "A", phoneNumberId: "111" });
    expect(r.outcome).toBe("ok");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      store_id: "A",
      phone_number_id: "111",
      status: "conectado",
      details: { business_account_id: "W1" },
    });
  });
  it("reconectar mantém o mesmo vínculo (sem duplicar) e não aceita número de outra loja", async () => {
    rows = [
      linked(),
      linked({ id: "c2", store_id: "B", phone_number_id: "222", status: "conectado" }),
    ];
    await verifyStoreConnection(deps(), { storeId: "A", phoneNumberId: "111" });
    expect(rows.filter((r) => r.store_id === "A")).toHaveLength(1);
    await expect(
      verifyStoreConnection(deps(), { storeId: "A", phoneNumberId: "222" }),
    ).rejects.toThrow("outra loja");
    expect(rows.find((r) => r.store_id === "B")!.status).toBe("conectado");
  });
});
