import { useEffect, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { WifiOff } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { installNativeBridges, isNativeApp } from "@/lib/native-app";

/**
 * Comportamento de app (só dentro do iPhone/Android): botão voltar, retomada, barra de status e tela de abertura.
 * No navegador não faz nada além do aviso de conexão (OfflineBanner).
 */
export function NativeShell({ queryClient }: { queryClient: QueryClient }) {
  const router = useRouter();
  useEffect(() => {
    if (!isNativeApp()) return;
    installNativeBridges();
    const off: Array<() => void> = [];
    let alive = true;
    void (async () => {
      const [{ App }, { SplashScreen }, { StatusBar, Style }] = await Promise.all([
        import("@capacitor/app"),
        import("@capacitor/splash-screen"),
        import("@capacitor/status-bar"),
      ]);
      if (!alive) return;
      await SplashScreen.hide().catch(() => undefined);
      const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
      await StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }).catch(() => undefined);

      // Android: voltar navega para a tela anterior; na primeira tela, manda o app para o fundo (não fecha).
      const back = await App.addListener("backButton", ({ canGoBack }) => {
        if (document.querySelector("[role=dialog][data-state=open]")) {
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          return;
        }
        if (canGoBack) router.history.back();
        else void App.minimizeApp();
      });
      // Retomada: renova a sessão e busca de novo os dados da tela (vendas feitas no PC aparecem aqui).
      const state = await App.addListener("appStateChange", ({ isActive }) => {
        if (isActive) {
          void supabase.auth.startAutoRefresh();
          void queryClient.invalidateQueries();
        } else {
          void supabase.auth.stopAutoRefresh();
        }
      });
      // Toque na notificação de venda: abre o destino dentro do app (só caminhos /app; login e permissão
      // continuam sendo conferidos pelas rotas e pelo banco).
      const { PushNotifications } = await import("@capacitor/push-notifications");
      const tap = await PushNotifications.addListener("pushNotificationActionPerformed", (a) => {
        const raw = (a.notification.data as { url?: unknown } | undefined)?.url;
        const href = typeof raw === "string" && /^\/app(\/|$|\?)/.test(raw) ? raw : "/app";
        void router.navigate({ href });
      });
      off.push(
        () => void back.remove(),
        () => void state.remove(),
        () => void tap.remove(),
      );
    })();
    return () => {
      alive = false;
      off.forEach((f) => f());
    };
  }, [router, queryClient]);
  return null;
}

/** Aviso de sem internet (navegador e app). Ao voltar, os dados da tela são buscados de novo. */
export function OfflineBanner({ queryClient }: { queryClient: QueryClient }) {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    setOnline(navigator.onLine);
    const up = () => {
      setOnline(true);
      void queryClient.invalidateQueries();
    };
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    let removeNative: (() => void) | undefined;
    if (isNativeApp()) {
      void import("@capacitor/network").then(async ({ Network }) => {
        setOnline((await Network.getStatus()).connected);
        const h = await Network.addListener("networkStatusChange", (s) =>
          s.connected ? up() : down(),
        );
        removeNative = () => void h.remove();
      });
    }
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
      removeNative?.();
    };
  }, [queryClient]);
  if (online) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-2 bg-destructive px-3 pb-1.5 pt-[calc(env(safe-area-inset-top)+0.375rem)] text-xs font-medium text-destructive-foreground"
    >
      <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
      Sem internet. Nada pode ser salvo até a conexão voltar.
    </div>
  );
}
