// Configuração explícita do Vite, sem dependências do Lovable.
// Reproduz os plugins que o antigo wrapper montava: Tailwind, caminhos do tsconfig,
// TanStack Start (com o entry de servidor em src/server.ts), Nitro (só no build) e React.
//
// Destino do deploy: definido por NITRO_PRESET no momento do build.
//   - padrão: "cloudflare-module" (mesmo destino que o app tinha no Lovable)
//   - na Netlify: "netlify" automaticamente (a Netlify define NETLIFY=true no build)
//   - outros: "node-server", "vercel", "netlify" etc.
import { defineConfig, loadEnv, type PluginOption, type UserConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import tsConfigPaths from "vite-tsconfig-paths";
import viteReact from "@vitejs/plugin-react";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";

export default defineConfig(async ({ command, mode }): Promise<UserConfig> => {
  // Build das telas para os aplicativos (Capacitor): SPA estática; o servidor continua sendo o site publicado.
  const mobile = process.env["MOBILE_BUILD"] === "1";
  const plugins: PluginOption[] = [
    tailwindcss(),
    tsConfigPaths({ projects: ["./tsconfig.json"] }),
    tanstackStart({
      ...(mobile ? { spa: { enabled: true } } : {}),
      // Redireciona o entry de servidor do TanStack Start para src/server.ts (wrapper de erros de SSR).
      server: { entry: "server" },
      importProtection: {
        behavior: "error",
        client: { files: ["**/server/**"], specifiers: ["server-only"] },
      },
    }),
  ];

  // No build dos apps o Start gera dist/client + dist/server sozinho (o prerender do shell usa esse servidor local).
  if (command === "build" && !mobile) {
    const { nitro } = await import("nitro/vite");
    // NITRO_PRESET explícito vence; na Netlify (NETLIFY=true no build) usa o formato dela; senão, Cloudflare.
    const preset = process.env["NITRO_PRESET"] || (process.env["NETLIFY"] ? "netlify" : "cloudflare-module");
    plugins.push(
      nitro({
        preset,
        ...(preset.startsWith("cloudflare") ? { cloudflare: { nodeCompat: true, deployConfig: true } } : {}),
      }),
    );
  }

  plugins.push(viteReact());

  const devAllowedHosts = (loadEnv(mode, process.cwd(), "")["DEV_ALLOWED_HOSTS"] ?? "")
    .split(",").map((h) => h.trim()).filter(Boolean);

  // Variáveis VITE_* do .env entram no bundle do navegador (comportamento anterior).
  const define: Record<string, string> = {};
  for (const [key, value] of Object.entries(loadEnv(mode, process.cwd(), "VITE_"))) {
    define[`import.meta.env.${key}`] = JSON.stringify(value);
  }
  // Marca o build dos aplicativos (o mesmo código decide em tempo de execução se está no app nativo).
  define["import.meta.env.VITE_MOBILE_APP"] = JSON.stringify(mobile ? "1" : "");

  return {
    define,
    plugins,
    css: { transformer: "lightningcss" },
    resolve: {
      alias: { "@": `${process.cwd()}/src` },
      dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime", "@tanstack/react-query", "@tanstack/query-core"],
    },
    optimizeDeps: {
      include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime"],
    },
    server: {
      // Só o próprio computador. Para abrir pelo celular na mesma rede: DEV_HOST=0.0.0.0 no .env (expõe o servidor de desenvolvimento à rede).
      host: loadEnv(mode, process.cwd(), "")["DEV_HOST"] || "localhost",
      port: 8080,
      // Só desenvolvimento: libera endereços externos (ex. túnel HTTPS para receber o webhook da Meta).
      // DEV_ALLOWED_HOSTS=".trycloudflare.com" ou "meu-tunel.ngrok-free.app" (separe vários por vírgula).
      ...(devAllowedHosts.length ? { allowedHosts: devAllowedHosts } : {}),
    },
  };
});
