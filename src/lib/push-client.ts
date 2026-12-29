// Web Push no navegador: service worker, permissão (só depois de um clique), inscrição e marca da conta aberta.
import { Capacitor } from "@capacitor/core";
import { deviceSupport, pushUserTag, type DeviceSupport } from "./sale-push";

const NATIVE_KEY = "mli-push-native";
const isNative = () => typeof window !== "undefined" && Capacitor.isNativePlatform();

/** O que as telas usam de uma inscrição (Web Push ou aparelho do app). */
export type DeviceSubscription = { endpoint: string; unsubscribe: () => Promise<boolean> };

const SESSION_CACHE = "mli-push-session";
const SESSION_KEY = "/__mli_push_user";
const OWNER_KEY = "mli-push-user";

export function currentSupport(): DeviceSupport {
  if (typeof window === "undefined") return { ok: false, reason: "sem_suporte" };
  // No app instalado (iPhone/Android) o push é nativo: não depende de Tela de Início nem de service worker.
  if (isNative()) return { ok: true };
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

export async function permissionState(): Promise<NotificationPermission | "indisponivel"> {
  if (isNative()) {
    const { PushNotifications } = await import("@capacitor/push-notifications");
    const p = (await PushNotifications.checkPermissions()).receive;
    return p === "granted" ? "granted" : p === "denied" ? "denied" : "default";
  }
  return typeof Notification === "undefined" ? "indisponivel" : Notification.permission;
}

async function registration() {
  return navigator.serviceWorker.register("/sw.js", { scope: "/" });
}
export async function existingSubscription(): Promise<DeviceSubscription | null> {
  if (isNative()) {
    const endpoint = readLocal(NATIVE_KEY);
    if (!endpoint) return null;
    return {
      endpoint,
      unsubscribe: async () => {
        writeLocal(NATIVE_KEY, null);
        const { PushNotifications } = await import("@capacitor/push-notifications");
        await PushNotifications.unregister().catch(() => undefined);
        return true;
      },
    };
  }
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

function readLocal(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function writeLocal(k: string, v: string | null) {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* sem armazenamento */
  }
}

/**
 * App (iPhone/Android): pede a permissão do sistema (só a partir de um clique), registra no APNs/FCM e envia o token
 * ao servidor. Também usado em silêncio ao abrir o app, para renovar um token que o sistema trocou.
 */
export async function nativeRegister(
  save: (platform: "ios" | "android", token: string) => Promise<{ endpoint: string }>,
  opts: { ask: boolean },
): Promise<{ ok: true; endpoint: string } | { ok: false; reason: "negada" | "fechada" | "falhou" }> {
  const { PushNotifications } = await import("@capacitor/push-notifications");
  let perm = (await PushNotifications.checkPermissions()).receive;
  if (perm !== "granted" && opts.ask) perm = (await PushNotifications.requestPermissions()).receive;
  if (perm === "denied") return { ok: false, reason: "negada" };
  if (perm !== "granted") return { ok: false, reason: "fechada" };
  // Remove só os próprios ouvintes (o toque na notificação tem o dele, instalado ao abrir o app).
  const handles: Array<{ remove: () => Promise<void> }> = [];
  const token = await new Promise<string | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), 15_000);
    void PushNotifications.addListener("registration", (t) => {
      clearTimeout(timer);
      resolve(t.value);
    }).then((h) => handles.push(h));
    void PushNotifications.addListener("registrationError", () => {
      clearTimeout(timer);
      resolve(null);
    }).then((h) => handles.push(h));
    void PushNotifications.register();
  });
  await Promise.all(handles.map((h) => h.remove().catch(() => undefined)));
  if (!token) return { ok: false, reason: "falhou" };
  const platform = Capacitor.getPlatform() === "ios" ? "ios" : "android";
  const { endpoint } = await save(platform, token);
  writeLocal(NATIVE_KEY, endpoint);
  return { ok: true, endpoint };
}
