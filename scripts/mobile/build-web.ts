// Gera as telas dos aplicativos em mobile/www (Capacitor). Uso: bun run mobile:build
// - build "mobile" do Vite (MOBILE_BUILD=1): SPA estática, sem servidor;
// - exige VITE_PUBLIC_APP_URL em https (é para lá que o app manda as server functions e de onde vêm os links);
// - não copia o service worker (no app o push é nativo).
import { cpSync, existsSync, renameSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";

function env(name: string): string {
  if (process.env[name]) return process.env[name]!;
  const r = spawnSync(
    "bun",
    [
      "-e",
      `import { loadEnv } from "vite"; console.log(loadEnv("production", process.cwd(), "VITE_")["${name}"] ?? "")`,
    ],
    { encoding: "utf8" },
  );
  return r.stdout.trim();
}

// Teste local (bun run mobile:local): o app no emulador usa o servidor deste computador
// (Android: http://10.0.2.2:8080; simulador do iPhone: http://localhost:8080). NUNCA para as lojas.
const local = process.argv.includes("--local");
const site = local
  ? (process.env["MOBILE_API_URL"] ?? "http://10.0.2.2:8080")
  : env("VITE_PUBLIC_APP_URL");
if (local) {
  if (!/^http:\/\/(10\.0\.2\.2|localhost|127\.0\.0\.1)(:\d+)?$/.test(site)) {
    console.error(
      "No modo local, MOBILE_API_URL deve ser http://10.0.2.2:8080 (Android) ou http://localhost:8080 (iPhone).",
    );
    process.exit(1);
  }
  console.warn(`ATENÇÃO: build de TESTE ligado a ${site}. Não envie este build para as lojas.`);
} else if (!/^https:\/\/[^/]+/.test(site) || /localhost|127\.0\.0\.1/.test(site)) {
  console.error(
    "VITE_PUBLIC_APP_URL precisa ser o endereço https publicado do Gestão (o app usa o mesmo servidor).",
  );
  process.exit(1);
}

rmSync("dist", { recursive: true, force: true });
const build = spawnSync("bun", ["run", "build"], {
  stdio: "inherit",
  env: {
    ...process.env,
    MOBILE_BUILD: "1",
    VITE_PUBLIC_APP_URL: site,
    VITE_MOBILE_LOCAL: local ? "1" : "",
  },
});
if (build.status !== 0) process.exit(build.status ?? 1);
if (!existsSync("dist/client/_shell.html")) {
  console.error("O build não gerou dist/client/_shell.html.");
  process.exit(1);
}
rmSync("mobile/www", { recursive: true, force: true });
cpSync("dist/client", "mobile/www", { recursive: true });
renameSync("mobile/www/_shell.html", "mobile/www/index.html");
rmSync("mobile/www/sw.js", { force: true });
// O build do site (Netlify) usa a mesma pasta dist: limpa para não publicar por engano o build do app.
rmSync("dist", { recursive: true, force: true });
console.log(`Telas do app em mobile/www (servidor: ${site}).`);
