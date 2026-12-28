import { describe, expect, it, vi } from "vitest";
import {
  deviceSupport,
  isPushEndpoint,
  pushBody,
  pushMessage,
  pushOutcome,
  pushUrl,
  pushUserTag,
  type ClaimedPush,
} from "./sale-push";
import { runSalePush, vapidConfig, type Sender } from "./sale-push.server";

const base: ClaimedPush = {
  id: "o1",
  endpoint: "https://fcm.googleapis.com/fcm/send/abc",
  p256dh: "p".repeat(40),
  auth: "a".repeat(16),
  user_id: "u1",
  kind: "sale_completed",
  sale_id: "s1",
  historical_sale_id: null,
  total: 4590,
  hide_amount: false,
  seller_only: false,
  expires_at: new Date(Date.now() + 3600_000).toISOString(),
};

describe("texto da notificação", () => {
  it("mostra o valor no formato do exemplo", () => {
    expect(pushBody(4590, false)).toBe("Venda de R$ 4.590,00 confirmada na sua loja.");
  });
  it("oculta o valor quando o usuário pediu", () => {
    expect(pushBody(4590, true)).toBe("Nova venda confirmada na sua loja.");
  });
  it("nunca leva dados do cliente: só título, valor, link, tag e marca da conta", () => {
    const m = pushMessage(base, "tag");
    expect(Object.keys(m).sort()).toEqual(["body", "tag", "title", "uid", "url"]);
    expect(m.title).toBe("Nova venda! 💰");
  });
});

describe("destino do toque", () => {
  it("venda do Gestão abre a venda", () => expect(pushUrl(base)).toBe("/app/vendas/s1"));
  it("venda do Mercado Phone abre a venda importada", () =>
    expect(pushUrl({ ...base, kind: "mp_sale", sale_id: null, historical_sale_id: "h1" })).toBe(
      "/app/vendas/historico/h1",
    ));
  it("vendedor vai para Minhas vendas", () =>
    expect(pushUrl({ ...base, seller_only: true })).toBe("/app/minhas-vendas"));
});

describe("resposta do serviço de push", () => {
  it.each([
    [201, "aceita"],
    [404, "inscricao_invalida"],
    [410, "inscricao_invalida"],
    [429, "temporaria"],
    [503, "temporaria"],
    [null, "temporaria"],
    [400, "permanente"],
    [403, "permanente"],
    [413, "permanente"],
  ] as const)("%s → %s", (code, out) => expect(pushOutcome(code)).toBe(out));
});

describe("endereço de push", () => {
  it("aceita os serviços dos navegadores", () => {
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/x")).toBe(true);
    expect(isPushEndpoint("https://web.push.apple.com/QK1")).toBe(true);
    expect(isPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
  });
  it("recusa outros servidores (não vira um proxy de requisições)", () => {
    expect(isPushEndpoint("https://evil.example.com/fcm.googleapis.com")).toBe(false);
    expect(isPushEndpoint("http://fcm.googleapis.com/x")).toBe(false);
    expect(isPushEndpoint("https://fcm.googleapis.com:8443/x")).toBe(false);
    expect(isPushEndpoint("https://169.254.169.254/")).toBe(false);
    expect(isPushEndpoint("nada")).toBe(false);
  });
});

describe("suporte do aparelho", () => {
  const env = {
    maxTouchPoints: 5,
    standalone: false,
    secure: true,
    hasServiceWorker: true,
    hasPushManager: true,
    hasNotification: true,
  };
  const iphone = (v: string) =>
    `Mozilla/5.0 (iPhone; CPU iPhone OS ${v} like Mac OS X) AppleWebKit/605.1.15 Safari/604.1`;
  it("iPhone no Safari pede para instalar na Tela de Início", () =>
    expect(deviceSupport({ ...env, userAgent: iphone("17_2") })).toEqual({
      ok: false,
      reason: "ios_instalar",
    }));
  it("iPhone instalado funciona", () =>
    expect(deviceSupport({ ...env, standalone: true, userAgent: iphone("17_2") })).toEqual({
      ok: true,
    }));
  it("iOS antes do 16.4 não tem push", () =>
    expect(deviceSupport({ ...env, standalone: true, userAgent: iphone("16_3") })).toEqual({
      ok: false,
      reason: "ios_antigo",
    }));
  it("iPad que se apresenta como Mac também precisa instalar", () =>
    expect(
      deviceSupport({
        ...env,
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605",
      }),
    ).toEqual({ ok: false, reason: "ios_instalar" }));
  it("Android no Chrome funciona no navegador", () =>
    expect(
      deviceSupport({ ...env, userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile" }),
    ).toEqual({ ok: true }));
  it("navegador sem PushManager", () =>
    expect(
      deviceSupport({
        ...env,
        hasPushManager: false,
        userAgent: "Mozilla/5.0 (Linux; Android 14)",
      }),
    ).toEqual({ ok: false, reason: "sem_suporte" }));
  it("sem https", () =>
    expect(deviceSupport({ ...env, secure: false, userAgent: "x" })).toEqual({
      ok: false,
      reason: "sem_https",
    }));
});

describe("configuração VAPID", () => {
  it("exige as três variáveis e um subject mailto: ou https:", () => {
    expect(vapidConfig({})).toBeNull();
    expect(
      vapidConfig({ VAPID_PUBLIC_KEY: "a", VAPID_PRIVATE_KEY: "b", VAPID_SUBJECT: "loja" }),
    ).toBeNull();
    expect(
      vapidConfig({
        VAPID_PUBLIC_KEY: "a",
        VAPID_PRIVATE_KEY: "b",
        VAPID_SUBJECT: "mailto:x@y.com",
      }),
    ).toEqual({ publicKey: "a", privateKey: "b", subject: "mailto:x@y.com" });
  });
});

describe("marca da conta", () => {
  it("é estável, não contém o id e difere entre contas", async () => {
    const a = await pushUserTag("99c21b34-adc4-4474-8c77-aed9c1755f86");
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toContain("99c21b34");
    expect(await pushUserTag("99c21b34-adc4-4474-8c77-aed9c1755f86")).toBe(a);
    expect(await pushUserTag("outro")).not.toBe(a);
  });
});

describe("rodada da fila", () => {
  function rpcWith(rows: ClaimedPush[]) {
    const finished: Record<string, unknown>[] = [];
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
      if (fn === "push_claim") return { data: rows, error: null };
      finished.push(args);
      return { data: "ok", error: null };
    });
    return { rpc, finished };
  }

  it("envia o que o banco liberou e registra cada resultado", async () => {
    const { rpc, finished } = rpcWith([base, { ...base, id: "o2" }, { ...base, id: "o3" }]);
    const codes = [201, 410, 503];
    const send: Sender = vi.fn(async () => ({ status: codes.shift()!, error: null }));
    const r = await runSalePush({ rpc, send });
    expect(r).toMatchObject({ claimed: 3, aceita: 1, inscricao_invalida: 1, temporaria: 1 });
    expect(finished.map((f) => f["_outcome"])).toEqual([
      "aceita",
      "inscricao_invalida",
      "temporaria",
    ]);
  });

  it("o TTL enviado é o tempo que falta até a validade", async () => {
    const now = Date.parse("2026-12-28T12:00:00Z");
    const { rpc } = rpcWith([{ ...base, expires_at: "2026-12-28T13:00:00Z" }]);
    const send = vi.fn<Sender>(async () => ({ status: 201, error: null }));
    await runSalePush({ rpc, send, now: () => now });
    expect(send.mock.calls[0]![2]).toBe(3600);
  });

  it("não envia o que já venceu", async () => {
    const { rpc, finished } = rpcWith([{ ...base, expires_at: "2000-01-01T00:00:00Z" }]);
    const send = vi.fn<Sender>();
    await runSalePush({ rpc, send });
    expect(send).not.toHaveBeenCalled();
    expect(finished[0]!["_outcome"]).toBe("permanente");
  });

  it("falha ao pegar a fila é reportada sem enviar nada", async () => {
    const send = vi.fn<Sender>();
    const rpc = vi.fn(async () => ({ data: null, error: { message: "boom" } }));
    await expect(runSalePush({ rpc, send })).rejects.toThrow("push_claim");
    expect(send).not.toHaveBeenCalled();
  });
});
