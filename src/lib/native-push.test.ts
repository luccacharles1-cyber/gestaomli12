import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  apnsConfig,
  apnsPayload,
  apnsProviderToken,
  apnsResult,
  fcmConfig,
  fcmMessage,
  fcmResult,
  sendFcm,
} from "./native-push.server";
import { isDeviceAddress, nativeDeviceAddress, nativeOutcome } from "./sale-push";
import { outcomeFor } from "./sale-push.server";

const msg = {
  title: "Nova venda! 💰",
  body: "Venda de R$ 10,00 confirmada na sua loja.",
  url: "/app/vendas/s1",
  tag: "venda-s1",
  uid: "x",
};

describe("APNs", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const cfg = {
    keyId: "ABC123DEFG",
    teamId: "TEAM123456",
    privateKey: pem,
    topic: "com.example.gestaomli",
    production: true,
  };

  it("token ES256 com kid/iss/iat e assinatura válida; reaproveitado por 40 min", () => {
    const t0 = Date.parse("2026-12-28T12:00:00Z");
    const tok = apnsProviderToken(cfg, t0);
    const [h, b, s] = tok.split(".");
    expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({
      alg: "ES256",
      kid: "ABC123DEFG",
    });
    expect(JSON.parse(Buffer.from(b!, "base64url").toString())).toEqual({
      iss: "TEAM123456",
      iat: t0 / 1000,
    });
    expect(
      verify(
        "sha256",
        Buffer.from(`${h}.${b}`),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(s!, "base64url"),
      ),
    ).toBe(true);
    expect(apnsProviderToken(cfg, t0 + 39 * 60_000)).toBe(tok);
    expect(apnsProviderToken(cfg, t0 + 41 * 60_000)).not.toBe(tok);
  });
  it("corpo: alerta + som padrão; destino fora de aps; sem dados do cliente", () => {
    expect(apnsPayload(msg)).toEqual({
      aps: { alert: { title: msg.title, body: msg.body }, sound: "default" },
      url: "/app/vendas/s1",
    });
  });
  it("só 410 desativa o aparelho", () => {
    expect(apnsResult(200, null).dead).toBeFalsy();
    expect(apnsResult(410, "Unregistered").dead).toBe(true);
    expect(apnsResult(400, "BadDeviceToken").dead).toBe(false);
    expect(nativeOutcome(apnsResult(410, "Unregistered"))).toBe("inscricao_invalida");
    expect(nativeOutcome(apnsResult(400, "BadDeviceToken"))).toBe("permanente");
    expect(nativeOutcome(apnsResult(403, "ExpiredProviderToken"))).toBe("permanente");
    expect(nativeOutcome(apnsResult(429, "TooManyRequests"))).toBe("temporaria");
    expect(nativeOutcome(apnsResult(503, "ServiceUnavailable"))).toBe("temporaria");
    expect(nativeOutcome(apnsResult(null, null))).toBe("temporaria");
    expect(nativeOutcome(apnsResult(200, null))).toBe("aceita");
  });
  it("configuração exige as cinco variáveis", () => {
    expect(apnsConfig({})).toBeNull();
    expect(
      apnsConfig({
        APNS_KEY_ID: "a",
        APNS_TEAM_ID: "b",
        APNS_PRIVATE_KEY: "c",
        APNS_TOPIC: "d",
        APNS_ENV: "teste",
      }),
    ).toBeNull();
    expect(
      apnsConfig({ APNS_KEY_ID: "a", APNS_TEAM_ID: "b", APNS_PRIVATE_KEY: "c", APNS_TOPIC: "d" })
        ?.production,
    ).toBe(true);
    expect(
      apnsConfig({
        APNS_KEY_ID: "a",
        APNS_TEAM_ID: "b",
        APNS_PRIVATE_KEY: "c",
        APNS_TOPIC: "d",
        APNS_ENV: "sandbox",
      })?.production,
    ).toBe(false);
  });
});

describe("FCM", () => {
  it("mensagem v1 com validade e tag; data só com o destino", () => {
    expect(fcmMessage("tok", msg, 7200.9)).toEqual({
      message: {
        token: "tok",
        notification: { title: msg.title, body: msg.body },
        data: { url: "/app/vendas/s1" },
        android: { priority: "HIGH", ttl: "7200s", notification: { tag: "venda-s1" } },
      },
    });
  });
  it("só UNREGISTERED/404 desativa", () => {
    expect(nativeOutcome(fcmResult(404, "UNREGISTERED"))).toBe("inscricao_invalida");
    expect(nativeOutcome(fcmResult(400, "INVALID_ARGUMENT"))).toBe("permanente");
    expect(nativeOutcome(fcmResult(403, "SENDER_ID_MISMATCH"))).toBe("permanente");
    expect(nativeOutcome(fcmResult(429, "QUOTA_EXCEEDED"))).toBe("temporaria");
    expect(nativeOutcome(fcmResult(503, "UNAVAILABLE"))).toBe("temporaria");
    expect(nativeOutcome(fcmResult(200, null))).toBe("aceita");
  });
  it("sem credenciais válidas não chama o Firebase", async () => {
    const f = vi.fn();
    const r = await sendFcm(
      { projectId: "p", clientEmail: "x@y.iam.gserviceaccount.com", privateKey: "inválida" },
      "tok",
      msg,
      60,
      f as never,
    );
    expect(f).not.toHaveBeenCalled();
    expect(r.status).toBeNull();
    expect(fcmConfig({})).toBeNull();
  });
});

describe("endereço do aparelho do app", () => {
  it("iPhone: token hex; Android: token FCM", () => {
    expect(nativeDeviceAddress("ios", "AB".repeat(32))).toBe(`apns:${"ab".repeat(32)}`);
    expect(nativeDeviceAddress("ios", "não-hex")).toBeNull();
    expect(nativeDeviceAddress("android", "abc:DEF_ghi-123456789012345")).toBe(
      "fcm:abc:DEF_ghi-123456789012345",
    );
    expect(nativeDeviceAddress("android", "x y")).toBeNull();
    expect(isDeviceAddress(`apns:${"ab".repeat(32)}`)).toBe(true);
    expect(isDeviceAddress("apns:../../x")).toBe(false);
    expect(isDeviceAddress("https://fcm.googleapis.com/fcm/send/x")).toBe(true);
  });
  it("resultado conforme o tipo: no navegador 404 desativa, no app APNs 404 (BadPath) não", () => {
    expect(outcomeFor("https://fcm.googleapis.com/fcm/send/x", { status: 404, error: null })).toBe(
      "inscricao_invalida",
    );
    expect(outcomeFor(`apns:${"ab".repeat(32)}`, { status: 404, error: null })).toBe("permanente");
  });
});
