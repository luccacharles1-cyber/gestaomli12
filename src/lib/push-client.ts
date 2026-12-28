// Web Push no navegador: service worker, permissão (só depois de um clique), inscrição e marca da conta aberta.
import { deviceSupport, pushUserTag, type DeviceSupport } from "./sale-push";

const SESSION_CACHE = "mli-push-session";
const SESSION_KEY = "/__mli_push_user";
const OWNER_KEY = "mli-push-user";

export function currentSupport(): DeviceSupport {
  if (typeof window === "undefined") return { ok: false, reason: "sem_suporte" };
  return deviceSupport({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    standalone:
      window.matchMedia?.("(display-mode: standalone)").matches === true ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true,
    secure: window.isSecureContext,
    hasServiceWorker: "serviceWorker" in navigator,
    hasPushManager: "PushManager" in window,
    hasNotification: "Notification" in window,
  });
}

export const permissionState = (): NotificationPermission | "indisponivel" =>
  typeof Notification === "undefined" ? "indisponivel" : Notification.permission;

async function registration() {
  return navigator.serviceWorker.register("/sw.js", { scope: "/" });
}
export async function existingSubscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** Marca, para o service worker, qual conta está aberta neste aparelho (vazio = nenhuma). */
export async function markSessionUser(userId: string | null) {
  if (typeof caches === "undefined") return;
  const cache = await caches.open(SESSION_CACHE);
  if (!userId) {
    await cache.delete(SESSION_KEY);
    return;
  }
  await cache.put(
    SESSION_KEY,
    new Response(await pushUserTag(userId), { headers: { "Content-Type": "text/plain" } }),
  );
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export type SubscriptionJson = { endpoint: string; p256dh: string; auth: string; label: string };

/** Pede permissão (chamar só a partir de um clique) e inscreve o aparelho. Não grava nada no servidor. */
export async function subscribeThisDevice(
  publicKey: string,
): Promise<
  { ok: true; sub: SubscriptionJson } | { ok: false; reason: "negada" | "fechada" | "falhou" }
> {
  const permission = await Notification.requestPermission();
  if (permission === "denied") return { ok: false, reason: "negada" };
  if (permission !== "granted") return { ok: false, reason: "fechada" };
  try {
    const reg = await registration();
    await navigator.serviceWorker.ready;
    const key = keyBytes(publicKey);
    let sub = await reg.pushManager.getSubscription();
    // Inscrição antiga com outra chave do servidor: troca.
    const old = sub?.options.applicationServerKey;
    if (sub && old && new Uint8Array(old).join() !== key.join()) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const j = sub.toJSON();
    if (!j.endpoint || !j.keys?.["p256dh"] || !j.keys?.["auth"])
      return { ok: false, reason: "falhou" };
    return {
      ok: true,
      sub: {
        endpoint: j.endpoint,
        p256dh: j.keys["p256dh"],
        auth: j.keys["auth"],
        label: deviceLabel(),
      },
    };
  } catch {
    return { ok: false, reason: "falhou" };
  }
}

function deviceLabel(): string {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Mac/.test(ua)
          ? "Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : "Navegador";
  const br = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "";
  return [os, br].filter(Boolean).join(" · ");
}

export const rememberDeviceOwner = (userId: string) => {
  try {
    localStorage.setItem(OWNER_KEY, userId);
  } catch {
    /* modo privado */
  }
};
export const deviceOwner = (): string | null => {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
};

/**
 * Tira este aparelho das notificações: apaga no servidor (se der) e cancela a inscrição no navegador.
 * Usado em "Desativar neste celular", ao sair da conta e quando outra conta abre neste aparelho.
 */
export async function forgetThisDevice(removeOnServer: (endpoint: string) => Promise<unknown>) {
  const sub = await existingSubscription().catch(() => null);
  if (sub) {
    await Promise.race([
      removeOnServer(sub.endpoint).catch(() => undefined),
      new Promise((r) => setTimeout(r, 4000)),
    ]);
    await sub.unsubscribe().catch(() => false);
  }
  try {
    localStorage.removeItem(OWNER_KEY);
  } catch {
    /* modo privado */
  }
  await markSessionUser(null).catch(() => undefined);
}
