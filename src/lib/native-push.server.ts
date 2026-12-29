// Envio das notificações para os aplicativos — SOMENTE SERVIDOR. Chaves só no ambiente do servidor.
//  iPhone: APNs direto (HTTP/2, token JWT ES256: kid = Key ID, iss = Team ID; renovado a cada 40 min, dentro da janela
//          de 20–60 min da Apple). Hosts: api.push.apple.com (produção) / api.sandbox.push.apple.com (desenvolvimento).
//  Android: FCM HTTP v1 (POST /v1/projects/<id>/messages:send, escopo firebase.messaging, token OAuth da conta de
//          serviço pela biblioteca oficial google-auth-library).
import { createPrivateKey, sign } from "node:crypto";
import type { PushMessage } from "./sale-push";

export type SendResult = { status: number | null; error: string | null; dead?: boolean };

// ---------------- APNs ----------------
export type ApnsConfig = {
  keyId: string;
  teamId: string;
  privateKey: string;
  topic: string;
  production: boolean;
};
export function apnsConfig(
  env: Record<string, string | undefined> = process.env,
): ApnsConfig | null {
  const keyId = env["APNS_KEY_ID"]?.trim();
  const teamId = env["APNS_TEAM_ID"]?.trim();
  const privateKey = env["APNS_PRIVATE_KEY"]?.replace(/\\n/g, "\n").trim();
  const topic = env["APNS_TOPIC"]?.trim();
  const mode = env["APNS_ENV"]?.trim() ?? "production";
  if (!keyId || !teamId || !privateKey || !topic || !/^(production|sandbox)$/.test(mode))
    return null;
  return { keyId, teamId, privateKey, topic, production: mode === "production" };
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");
let apnsJwt: { token: string; at: number; kid: string } | null = null;
export function apnsProviderToken(cfg: ApnsConfig, nowMs = Date.now()): string {
  if (apnsJwt && apnsJwt.kid === cfg.keyId && nowMs - apnsJwt.at < 40 * 60_000)
    return apnsJwt.token;
  const iat = Math.floor(nowMs / 1000);
  const head = b64url(JSON.stringify({ alg: "ES256", kid: cfg.keyId }));
  const body = b64url(JSON.stringify({ iss: cfg.teamId, iat }));
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), {
    key: createPrivateKey(cfg.privateKey),
    dsaEncoding: "ieee-p1363",
  });
  apnsJwt = { token: `${head}.${body}.${b64url(sig)}`, at: nowMs, kid: cfg.keyId };
  return apnsJwt.token;
}

/** Corpo do APNs: alerta + som padrão do sistema; o destino vai como chave própria, fora de "aps". */
export function apnsPayload(m: PushMessage) {
  return { aps: { alert: { title: m.title, body: m.body }, sound: "default" }, url: m.url };
}

/** 410 (Unregistered/ExpiredToken) = aparelho morto. BadDeviceToken pode ser ambiente trocado: não desativa. */
export function apnsResult(status: number | null, reason: string | null): SendResult {
  if (status === 200) return { status, error: null };
  return {
    status,
    error: reason ? `APNs ${status}: ${reason}` : `APNs ${status ?? "sem resposta"}`,
    dead: status === 410,
  };
}

export async function sendApns(
  cfg: ApnsConfig,
  deviceToken: string,
  m: PushMessage,
  ttlSeconds: number,
): Promise<SendResult> {
  if (!/^[0-9a-f]{32,200}$/.test(deviceToken))
    return { status: 400, error: "Token do aparelho inválido" };
  const http2 = await import("node:http2");
  const host = cfg.production ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com";
  const body = JSON.stringify(apnsPayload(m));
  return new Promise<SendResult>((resolve) => {
    let done = false;
    const finish = (r: SendResult) => {
      if (done) return;
      done = true;
      try {
        client.close();
      } catch {
        /* já fechado */
      }
      resolve(r);
    };
    const client = http2.connect(host);
    client.on("error", () => finish({ status: null, error: "Sem conexão com o APNs" }));
    const req = client.request({
      ":method": "POST",
      ":path": `/3/device/${deviceToken}`,
      authorization: `bearer ${apnsProviderToken(cfg)}`,
      "apns-topic": cfg.topic,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-expiration": String(
        Math.floor(Date.now() / 1000) + Math.max(0, Math.floor(ttlSeconds)),
      ),
      "apns-collapse-id": m.tag.slice(0, 64),
      "content-type": "application/json",
    });
    let status: number | null = null;
    let raw = "";
    req.setTimeout(10_000, () => {
      req.close();
      finish({ status: null, error: "APNs sem resposta" });
    });
    req.on("response", (h) => {
      status = Number(h[":status"]) || null;
    });
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      raw += c;
    });
    req.on("end", () => {
      let reason: string | null = null;
      try {
        reason = raw ? String((JSON.parse(raw) as { reason?: string }).reason ?? "") || null : null;
      } catch {
        reason = null;
      }
      finish(apnsResult(status, reason));
    });
    req.on("error", () => finish({ status: null, error: "Falha no envio ao APNs" }));
    req.end(body);
  });
}

// ---------------- FCM ----------------
export type FcmConfig = { projectId: string; clientEmail: string; privateKey: string };
export function fcmConfig(env: Record<string, string | undefined> = process.env): FcmConfig | null {
  const projectId = env["FCM_PROJECT_ID"]?.trim();
  const clientEmail = env["FCM_CLIENT_EMAIL"]?.trim();
  const privateKey = env["FCM_PRIVATE_KEY"]?.replace(/\\n/g, "\n").trim();
  if (!projectId || !clientEmail || !privateKey) return null;
  return { projectId, clientEmail, privateKey };
}

let fcmAuth: {
  email: string;
  client: { getAccessToken: () => Promise<{ token?: string | null }> };
} | null = null;
async function fcmAccessToken(cfg: FcmConfig): Promise<string> {
  if (!fcmAuth || fcmAuth.email !== cfg.clientEmail) {
    const { JWT } = await import("google-auth-library");
    fcmAuth = {
      email: cfg.clientEmail,
      client: new JWT({
        email: cfg.clientEmail,
        key: cfg.privateKey,
        scopes: ["https://www.googleapis.com/auth/firebase.messaging"],
      }),
    };
  }
  const t = await fcmAuth.client.getAccessToken();
  if (!t.token) throw new Error("Sem token de acesso do Google");
  return t.token;
}

/** Mensagem FCM: notificação visível + destino em data (só textos). Sem dados do cliente. */
export function fcmMessage(token: string, m: PushMessage, ttlSeconds: number) {
  return {
    message: {
      token,
      notification: { title: m.title, body: m.body },
      data: { url: m.url },
      android: {
        priority: "HIGH",
        ttl: `${Math.max(0, Math.floor(ttlSeconds))}s`,
        notification: { tag: m.tag },
      },
    },
  };
}

/** Só UNREGISTERED (404) significa token morto (documentação do FCM). */
export function fcmResult(status: number | null, errorCode: string | null): SendResult {
  if (status === 200) return { status, error: null };
  return {
    status,
    error: `FCM ${status ?? "sem resposta"}${errorCode ? `: ${errorCode}` : ""}`,
    dead: status === 404 || errorCode === "UNREGISTERED",
  };
}

export async function sendFcm(
  cfg: FcmConfig,
  token: string,
  m: PushMessage,
  ttlSeconds: number,
  f: typeof fetch = fetch,
): Promise<SendResult> {
  let access: string;
  try {
    access = await fcmAccessToken(cfg);
  } catch {
    return { status: null, error: "Não foi possível autenticar no Firebase" };
  }
  try {
    const res = await f(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/messages:send`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
        body: JSON.stringify(fcmMessage(token, m, ttlSeconds)),
        signal: AbortSignal.timeout(10_000),
      },
    );
    let code: string | null = null;
    if (!res.ok) {
      try {
        const j = (await res.json()) as {
          error?: { status?: string; details?: Array<{ errorCode?: string }> };
        };
        code = j.error?.details?.find((d) => d.errorCode)?.errorCode ?? j.error?.status ?? null;
      } catch {
        code = null;
      }
    }
    return fcmResult(res.status, code);
  } catch {
    return { status: null, error: "FCM sem resposta" };
  }
}
