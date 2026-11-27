// Configuração explícita do Vite, sem dependências do Lovable.
// Reproduz os plugins que o antigo wrapper montava: Tailwind, caminhos do tsconfig,
// TanStack Start (com o entry de servidor em src/server.ts), Nitro (só no build) e React.
//
// Destino do deploy: definido por NITRO_PRESET no momento do build.
//   - padrão: "cloudflare-module" (mesmo destino que o app tinha no Lovable)
//   - outros: "node-server", "vercel", "netlify" etc.
import { defineConfig, loadEnv, type PluginOption, type UserConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import tsConfigPaths from "vite-tsconfig-paths";
import viteReact from "@vitejs/plugin-react";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";

export default defineConfig(async ({ command, mode }): Promise<UserConfig> => {
  const plugins: PluginOption[] = [
    tailwindcss(),
    tsConfigPaths({ projects: ["./tsconfig.json"] }),
    tanstackStart({
      // Redireciona o entry de servidor do TanStack Start para src/server.ts (wrapper de erros de SSR).
      server: { entry: "server" },
      importProtection: {
        behavior: "error",
        client: { files: ["**/server/**"], specifiers: ["server-only"] },
      },
    }),
  ];

  if (command === "build") {
    const { nitro } = await import("nitro/vite");
    const preset = process.env["NITRO_PRESET"] || "cloudflare-module";
    plugins.push(
      nitro({
        preset,
        ...(preset.startsWith("cloudflare") ? { cloudflare: { nodeCompat: true, deployConfig: true } } : {}),
      }),
    );
  }

  plugins.push(viteReact());

  // Variáveis VITE_* do .env entram no bundle do navegador (comportamento anterior).
  const define: Record<string, string> = {};
  for (const [key, value] of Object.entries(loadEnv(mode, process.cwd(), "VITE_"))) {
    define[`import.meta.env.${key}`] = JSON.stringify(value);
  }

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
    server: { host: "::", port: 8080 },
  };
});
