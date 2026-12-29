// Aplicativos iPhone/Android (Capacitor 9). As telas são o build "mobile" (scripts/mobile/build-web.ts) e todo o
// servidor (server functions, banco, login) é o MESMO do site publicado em VITE_PUBLIC_APP_URL.
// appId: identificador PROVISÓRIO. Antes da primeira publicação o dono escolhe o definitivo (domínio que controla,
// ex.: br.com.<empresa>.gestao) e troca aqui, em ios/App/App.xcodeproj (PRODUCT_BUNDLE_IDENTIFIER) e em
// android/app/build.gradle (applicationId/namespace) — veja docs/aplicativos.md.
import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.example.gestaomli",
  appName: "MLI Gestão",
  webDir: "mobile/www",
  // Sem server.url: o app NÃO carrega o site remoto (a documentação do Capacitor diz que isso não é para produção).
  // cleartext (HTTP sem TLS) só no build de teste local (CAP_LOCAL=1), para falar com o servidor do computador.
  ...(process.env["CAP_LOCAL"] === "1" ? { server: { cleartext: true } } : {}),
  ios: { contentInset: "never" },
  // Só o build de teste local (CAP_LOCAL=1) libera chamar o servidor http do computador.
  android: { allowMixedContent: process.env["CAP_LOCAL"] === "1" },
  plugins: {
    SplashScreen: { launchAutoHide: false, backgroundColor: "#1c1d22", showSpinner: false },
    Keyboard: { resize: "body", resizeOnFullScreen: true },
    PushNotifications: { presentationOptions: ["alert", "sound"] },
    // Mantém o fetch do navegador (CORS conferido no servidor); o HTTP nativo não é usado.
    CapacitorHttp: { enabled: false },
  },
};

export default config;
