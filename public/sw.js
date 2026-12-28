// Service worker do Gestão MLI: só notificações de vendas (Web Push). Não intercepta requisições nem guarda cache
// de páginas, então não muda o carregamento nem as atualizações do sistema.
const SESSION_CACHE = "mli-push-session";
const SESSION_KEY = "/__mli_push_user";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

async function currentUserTag() {
  try {
    const cache = await caches.open(SESSION_CACHE);
    const hit = await cache.match(SESSION_KEY);
    return hit ? (await hit.text()).trim() : "";
  } catch {
    return "";
  }
}

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let data = {};
      try {
        data = event.data ? event.data.json() : {};
      } catch {
        data = {};
      }
      const url = typeof data.url === "string" && data.url.startsWith("/app") ? data.url : "/app";
      // Só mostra a venda se a conta aberta neste aparelho for a mesma que recebeu a notificação.
      const same = typeof data.uid === "string" && data.uid !== "" && data.uid === (await currentUserTag());
      const title = same && typeof data.title === "string" ? data.title : "Gestão MLI";
      const body = same && typeof data.body === "string" ? data.body : "Você tem uma nova notificação. Entre na sua conta para ver.";
      await self.registration.showNotification(title, {
        body,
        tag: typeof data.tag === "string" ? data.tag : undefined,
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        data: { url: same ? url : "/app" },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const raw = event.notification.data && event.notification.data.url;
  const path = typeof raw === "string" && raw.startsWith("/app") ? raw : "/app";
  const target = new URL(path, self.location.origin).href;
  event.waitUntil(
    (async () => {
      const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const c of list) {
        if (new URL(c.url).origin === self.location.origin && "focus" in c) {
          await c.focus();
          if ("navigate" in c) return c.navigate(target);
          return undefined;
        }
      }
      return self.clients.openWindow(target);
    })(),
  );
});
