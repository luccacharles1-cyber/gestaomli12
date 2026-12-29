// Notificações de vendas no celular (Web Push): regras puras usadas pelo servidor, pela tela e pelos testes.
import { formatBRL } from "./money";

export const PUSH_TITLE = "Nova venda! 💰";

export type PushPlatform = "web" | "ios" | "android";
export type ClaimedPush = {
  id: string;
  platform?: PushPlatform;
  endpoint: string;
  p256dh: string | null;
  auth: string | null;
  user_id: string;
  kind: "sale_completed" | "mp_sale" | string;
  sale_id: string | null;
  historical_sale_id: string | null;
  total: number | string | null;
  hide_amount: boolean;
  seller_only: boolean | null;
  expires_at: string;
};

/** Para onde o toque leva. Vendedor não abre a página de vendas: vai para Minhas vendas. */
export function pushUrl(
  p: Pick<ClaimedPush, "kind" | "sale_id" | "historical_sale_id" | "seller_only">,
): string {
  if (p.seller_only) return "/app/minhas-vendas";
  if (p.kind === "sale_completed" && p.sale_id) return `/app/vendas/${p.sale_id}`;
  if (p.kind === "mp_sale" && p.historical_sale_id)
    return `/app/vendas/historico/${p.historical_sale_id}`;
  return "/app";
}

/** Texto da tela bloqueada: nunca nome, telefone ou CPF do cliente; o valor só se o usuário não pediu para ocultar. */
export function pushBody(total: number | string | null, hideAmount: boolean): string {
  if (hideAmount || total == null || total === "") return "Nova venda confirmada na sua loja.";
  return `Venda de ${formatBRL(total).replace(/\u00a0/g, " ")} confirmada na sua loja.`;
}

export type PushMessage = { title: string; body: string; url: string; tag: string; uid: string };
export function pushMessage(p: ClaimedPush, uid: string): PushMessage {
  return {
    title: PUSH_TITLE,
    body: pushBody(p.total, p.hide_amount),
    url: pushUrl(p),
    // Mesmo tag = o aparelho substitui em vez de empilhar, se a mesma venda chegar de novo.
    tag: `venda-${p.sale_id ?? p.historical_sale_id ?? p.id}`,
    uid,
  };
}

export type PushOutcome = "aceita" | "temporaria" | "permanente" | "inscricao_invalida";
/** Resposta do serviço de push (RFC 8030). Sem status = falha de rede (temporária). */
export function pushOutcome(status: number | null): PushOutcome {
  if (status == null) return "temporaria";
  if (status >= 200 && status < 300) return "aceita";
  if (status === 404 || status === 410) return "inscricao_invalida";
  if (status === 429 || status >= 500) return "temporaria";
  return "permanente";
}

/** Serviços de push dos navegadores (Chrome/Android, Firefox, Safari/iPhone, Edge). Outros endereços são recusados. */
const PUSH_HOSTS = [
  /(^|\.)fcm\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/,
];
export function isPushEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return (
      u.protocol === "https:" &&
      !u.port &&
      endpoint.length <= 1000 &&
      PUSH_HOSTS.some((h) => h.test(u.hostname))
    );
  } catch {
    return false;
  }
}

/** Identifica a conta sem expor o id: o service worker só mostra a venda se a conta aberta no aparelho for a mesma. */
export async function pushUserTag(userId: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`mli-push:${userId}`)),
  );
  return [...bytes.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type DeviceSupport =
  { ok: true } | { ok: false; reason: "ios_instalar" | "ios_antigo" | "sem_suporte" | "sem_https" };
/** O que o aparelho permite. No iPhone/iPad o push só existe no app instalado na Tela de Início (iOS 16.4+). */
export function deviceSupport(env: {
  userAgent: string;
  maxTouchPoints: number;
  standalone: boolean;
  secure: boolean;
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
}): DeviceSupport {
  const ios =
    /iPhone|iPad|iPod/.test(env.userAgent) ||
    (/Macintosh/.test(env.userAgent) && env.maxTouchPoints > 1);
  if (!env.secure) return { ok: false, reason: "sem_https" };
  if (ios) {
    const m = /OS (\d+)[_.](\d+)/.exec(env.userAgent);
    const v = m ? Number(m[1]) + Number(m[2]) / 100 : null;
    if (v !== null && v < 16.04) return { ok: false, reason: "ios_antigo" };
    if (!env.standalone) return { ok: false, reason: "ios_instalar" };
  }
  if (!env.hasServiceWorker || !env.hasPushManager || !env.hasNotification)
    return { ok: false, reason: "sem_suporte" };
  return { ok: true };
}

/** Endereço de um aparelho dos aplicativos: "apns:<token hex>" (iPhone) ou "fcm:<token>" (Android). */
export function nativeDeviceAddress(platform: "ios" | "android", token: string): string | null {
  if (platform === "ios") return /^[0-9a-fA-F]{32,200}$/.test(token) ? `apns:${token.toLowerCase()}` : null;
  return /^[A-Za-z0-9_:-]{20,900}$/.test(token) ? `fcm:${token}` : null;
}
export function isNativeDeviceAddress(endpoint: string): boolean {
  return /^apns:[0-9a-f]{32,200}$/.test(endpoint) || /^fcm:[A-Za-z0-9_:-]{20,900}$/.test(endpoint);
}
/** Qualquer aparelho aceito: Web Push dos navegadores ou aplicativo. */
export const isDeviceAddress = (endpoint: string) => isPushEndpoint(endpoint) || isNativeDeviceAddress(endpoint);

/** Resultado de um envio nativo: só o "morto" documentado (APNs 410, FCM UNREGISTERED) desativa o aparelho. */
export function nativeOutcome(r: { status: number | null; dead?: boolean }): PushOutcome {
  if (r.dead) return "inscricao_invalida";
  if (r.status === 200) return "aceita";
  if (r.status == null || r.status === 429 || r.status >= 500) return "temporaria";
  return "permanente";
}
