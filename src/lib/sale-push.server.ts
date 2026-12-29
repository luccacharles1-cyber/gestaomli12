// Envio das notificações de vendas (Web Push com VAPID) — SOMENTE SERVIDOR. A chave privada fica só no ambiente.
import { apnsConfig, fcmConfig, sendApns, sendFcm } from "./native-push.server";
import {
  isPushEndpoint,
  nativeOutcome,
  pushMessage,
  pushOutcome,
  pushUserTag,
  type ClaimedPush,
  type PushMessage,
  type PushOutcome,
} from "./sale-push";

export type VapidConfig = { publicKey: string; privateKey: string; subject: string };
export function vapidConfig(
  env: Record<string, string | undefined> = process.env,
): VapidConfig | null {
  const publicKey = env["VAPID_PUBLIC_KEY"]?.trim();
  const privateKey = env["VAPID_PRIVATE_KEY"]?.trim();
  const subject = env["VAPID_SUBJECT"]?.trim();
  if (!publicKey || !privateKey || !subject || !/^(mailto:|https:\/\/)/.test(subject)) return null;
  return { publicKey, privateKey, subject };
}

export type Target = { endpoint: string; p256dh: string | null; auth: string | null; platform?: string };
export type SendResult = { status: number | null; error: string | null; dead?: boolean };
export type Sender = (
  target: Target,
  message: PushMessage,
  ttlSeconds: number,
) => Promise<SendResult>;

/** Envia um push cifrado (RFC 8291) com a biblioteca web-push. Nunca registra chaves nem o endereço completo. */
export function webPushSender(cfg: VapidConfig): Sender {
  return async (target, message, ttl) => {
    if (!isPushEndpoint(target.endpoint) || !target.p256dh || !target.auth)
      return { status: 400, error: "Endereço de push não reconhecido" };
    const webpush = (await import("web-push")).default;
    try {
      const r = await webpush.sendNotification(
        { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
        JSON.stringify(message),
        { vapidDetails: cfg, TTL: Math.max(0, Math.floor(ttl)), urgency: "high", timeout: 10_000 },
      );
      return { status: r.statusCode, error: null };
    } catch (e) {
      const status =
        typeof (e as { statusCode?: unknown }).statusCode === "number"
          ? (e as { statusCode: number }).statusCode
          : null;
      return { status, error: status ? `HTTP ${status}` : "Sem resposta do serviço de push" };
    }
  };
}

/** Escolhe o envio pelo tipo de aparelho: navegador (Web Push), iPhone (APNs) ou Android (FCM). */
export function deviceSender(env: Record<string, string | undefined> = process.env): Sender | null {
  const vapid = vapidConfig(env);
  const apns = apnsConfig(env);
  const fcm = fcmConfig(env);
  if (!vapid && !apns && !fcm) return null;
  const web = vapid ? webPushSender(vapid) : null;
  return async (target, message, ttl) => {
    if (target.endpoint.startsWith("apns:"))
      return apns ? sendApns(apns, target.endpoint.slice(5), message, ttl) : { status: null, error: "APNs não configurado" };
    if (target.endpoint.startsWith("fcm:"))
      return fcm ? sendFcm(fcm, target.endpoint.slice(4), message, ttl) : { status: null, error: "FCM não configurado" };
    return web ? web(target, message, ttl) : { status: null, error: "Web Push não configurado" };
  };
}

/** Resultado conforme o tipo de aparelho (Web Push usa os códigos HTTP do RFC 8030). */
export function outcomeFor(endpoint: string, r: SendResult): PushOutcome {
  return /^(apns|fcm):/.test(endpoint) ? nativeOutcome(r) : pushOutcome(r.status);
}

type Rpc = (
  fn: string,
  args: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

/** Uma rodada da fila: pega envios vencidos (o banco confere permissão e validade), envia e registra o resultado. */
export async function runSalePush(d: {
  rpc: Rpc;
  send: Sender;
  now?: () => number;
  limit?: number;
}) {
  const now = d.now ?? Date.now;
  const claimed = await d.rpc("push_claim", { _limit: d.limit ?? 50 });
  if (claimed.error) throw new Error(`push_claim: ${claimed.error.message}`);
  const rows = (claimed.data ?? []) as ClaimedPush[];
  const count: Record<PushOutcome, number> = {
    aceita: 0,
    temporaria: 0,
    permanente: 0,
    inscricao_invalida: 0,
  };
  for (const row of rows) {
    const ttl = (Date.parse(row.expires_at) - now()) / 1000;
    const r =
      ttl > 0
        ? await d.send(row, pushMessage(row, await pushUserTag(row.user_id)), ttl)
        : { status: null, error: "Expirada" };
    const outcome: PushOutcome = ttl > 0 ? outcomeFor(row.endpoint, r) : "permanente";
    count[outcome]++;
    const fin = await d.rpc("push_finish", {
      _id: row.id,
      _outcome: outcome,
      _code: r.status,
      _error: r.error,
    });
    if (fin.error) throw new Error(`push_finish: ${fin.error.message}`);
  }
  return { claimed: rows.length, ...count };
}
