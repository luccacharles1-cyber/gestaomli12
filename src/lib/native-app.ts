// Integração com os aplicativos (Capacitor). No navegador nada daqui muda o comportamento: cada função tem a
// alternativa web. Os plugins nativos são carregados sob demanda, só dentro do app.
import { Capacitor } from "@capacitor/core";
import { serverFnUrl } from "./app-origins";

export const isNativeApp = (): boolean =>
  typeof window !== "undefined" && Capacitor.isNativePlatform();
export const nativePlatform = (): "ios" | "android" | "web" =>
  isNativeApp() ? (Capacitor.getPlatform() as "ios" | "android") : "web";

/** Site publicado (o mesmo backend do navegador). Obrigatório no build dos apps. */
export const publicSiteUrl = (): string =>
  (import.meta.env["VITE_PUBLIC_APP_URL"] as string | undefined)?.replace(/\/+$/, "") ?? "";

/** No app, as server functions vão para o site publicado; na web e no servidor fica o fetch padrão. */
export const nativeServerFnFetch: typeof fetch | undefined =
  typeof window !== "undefined" &&
  Capacitor.isNativePlatform() &&
  // https sempre; http só no build de teste local (scripts/mobile/build-web.ts --local).
  (publicSiteUrl().startsWith("https://") ||
    (import.meta.env["VITE_MOBILE_LOCAL"] === "1" && publicSiteUrl().startsWith("http://")))
    ? (input, init) => fetch(serverFnUrl(input, publicSiteUrl()), init)
    : undefined;

/** Endereço base dos links enviados por e-mail: no app, o site publicado (o link abre no navegador). */
export function authLinkOrigin(): string {
  return isNativeApp() && publicSiteUrl() ? publicSiteUrl() : window.location.origin;
}

/**
 * Sessão do Supabase no app: Keychain (iOS) / Keystore (Android), sem sincronizar com o iCloud.
 * No navegador continua o localStorage.
 */
export function nativeAuthStorage() {
  let ready: Promise<typeof import("@aparajita/capacitor-secure-storage").SecureStorage> | null =
    null;
  const store = () =>
    (ready ??= import("@aparajita/capacitor-secure-storage").then(async ({ SecureStorage }) => {
      await SecureStorage.setSynchronize(false);
      await SecureStorage.setKeyPrefix("mli_");
      return SecureStorage;
    }));
  return {
    getItem: async (key: string) => (await store()).getItem(key),
    setItem: async (key: string, value: string) => (await store()).setItem(key, value),
    removeItem: async (key: string) => (await store()).removeItem(key),
  };
}

/** Abre um link externo (WhatsApp, mapas, sites): no app, no aplicativo/navegador do sistema. */
export async function openExternal(url: string) {
  if (!/^(https?:|mailto:|tel:|whatsapp:)/i.test(url)) return;
  if (!isNativeApp()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  if (/^https?:/i.test(url)) {
    const { Browser } = await import("@capacitor/browser");
    // wa.me e links universais abrem o app correspondente quando instalado.
    await Browser.open({ url });
    return;
  }
  window.location.href = url;
}

/**
 * Salva/compartilha um arquivo gerado no aparelho (PDF, planilha, imagem). No navegador: download normal.
 * No app: grava no cache do app e abre a folha de compartilhar do sistema (salvar em Arquivos, WhatsApp, e-mail…).
 */
export async function saveOrShareFile(blob: Blob, fileName: string, title?: string) {
  if (!isNativeApp()) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return;
  }
  const [{ Filesystem, Directory }, { Share }] = await Promise.all([
    import("@capacitor/filesystem"),
    import("@capacitor/share"),
  ]);
  const safe = fileName.replace(/[^\w.\-() ]+/g, "_").slice(0, 120) || "arquivo";
  const data = await blobToBase64(blob);
  const written = await Filesystem.writeFile({ path: safe, data, directory: Directory.Cache });
  await Share.share({ title: title ?? safe, files: [written.uri] });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** Compartilha um texto/link: folha do sistema no app; Web Share API ou cópia no navegador. */
export async function shareLink(opts: {
  title?: string;
  text?: string;
  url?: string;
}): Promise<"compartilhado" | "copiado" | "cancelado"> {
  try {
    if (isNativeApp()) {
      const { Share } = await import("@capacitor/share");
      await Share.share(opts);
      return "compartilhado";
    }
    if (navigator.share) {
      await navigator.share(opts);
      return "compartilhado";
    }
    await navigator.clipboard.writeText([opts.text, opts.url].filter(Boolean).join(" "));
    return "copiado";
  } catch {
    return "cancelado";
  }
}

/** Trata um endereço que o sistema tentaria abrir numa aba nova (só no app). */
export async function handleNativeUrl(url: string, fileName = "documento.pdf") {
  if (/^(blob:|data:)/i.test(url)) {
    const blob = await (await fetch(url)).blob();
    await saveOrShareFile(blob, fileName);
    return;
  }
  if (/^(https?:|mailto:|tel:|whatsapp:)/i.test(url)) await openExternal(url);
}

type FakeWindow = { closed: boolean; opener: null; close: () => void; location: { href: string } };

/**
 * Pontes do app, instaladas uma vez ao abrir (nunca no navegador). O WebView não tem abas nem pasta de downloads:
 * - window.open(url) → app/navegador do sistema (WhatsApp, sites) ou folha de compartilhar (PDF gerado);
 * - window.open("") seguido de .location.href = url (padrão usado para driblar bloqueio de pop-up) → idem;
 * - <a download> com arquivo gerado (jsPDF, imagens) → folha de compartilhar com o nome do arquivo.
 */
export function installNativeBridges(win: Window & typeof globalThis = window) {
  const flag = win as unknown as { __mliBridges?: boolean };
  if (flag.__mliBridges) return;
  flag.__mliBridges = true;
  const report = (e: unknown) =>
    console.warn("[app] não foi possível abrir", e instanceof Error ? e.message : e);

  win.open = ((url?: string | URL) => {
    const target = url ? String(url) : "";
    if (target && target !== "about:blank") {
      void handleNativeUrl(target).catch(report);
      return null;
    }
    let href = "";
    const fake: FakeWindow = {
      closed: false,
      opener: null,
      close: () => {
        fake.closed = true;
      },
      location: {
        get href() {
          return href;
        },
        set href(next: string) {
          href = next;
          if (!fake.closed) void handleNativeUrl(next).catch(report);
        },
      },
    };
    return fake as unknown as Window;
  }) as typeof win.open;

  const isDownload = (a: HTMLAnchorElement) =>
    a.hasAttribute("download") && /^(blob:|data:)/i.test(a.href);
  const proto = win.HTMLAnchorElement.prototype;
  const origClick = proto.click;
  proto.click = function (this: HTMLAnchorElement) {
    if (isDownload(this)) {
      void handleNativeUrl(this.href, this.download || "arquivo").catch(report);
      return;
    }
    return origClick.call(this);
  };
  const origDispatch = win.EventTarget.prototype.dispatchEvent;
  win.EventTarget.prototype.dispatchEvent = function (this: EventTarget, ev: Event) {
    if (ev.type === "click" && this instanceof win.HTMLAnchorElement && isDownload(this)) {
      void handleNativeUrl(this.href, this.download || "arquivo").catch(report);
      return false;
    }
    return origDispatch.call(this, ev);
  };
}
