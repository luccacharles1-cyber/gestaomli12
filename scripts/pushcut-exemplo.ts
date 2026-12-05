// Envia uma notificação de EXEMPLO do alerta de lead para o Pushcut, usando o mesmo corpo da tarefa
// agendada (pushcutPayload). Não lê nem grava o banco. Serve para testar o iPhone com o Gestão em localhost.
//
//   bun scripts/pushcut-exemplo.ts                      # cliente com nome, link para o IP do Mac na rede
//   bun scripts/pushcut-exemplo.ts --sem-nome           # sem nome cadastrado: mostra o número formatado
//   bun scripts/pushcut-exemplo.ts --nome "Ana" --minutos 14 --conversa <uuid> --loja <uuid>
//   bun scripts/pushcut-exemplo.ts --base https://xyz.trycloudflare.com   # link por um túnel
//   bun scripts/pushcut-exemplo.ts --simular            # só mostra o que seria enviado
//
// A URL do webhook vem de PUSHCUT_LEAD_ALERT_WEBHOOK_URL (o Bun lê o .env sozinho) e nunca é impressa.
import { networkInterfaces } from "node:os";
import { conversationLink, pushcutPayload } from "../src/lib/lead-alert";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const flag = (name: string) => args.includes(`--${name}`);

function lanBase(): string {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) return `http://${a.address}:8080`;
  }
  return "http://localhost:8080";
}

const base = opt("base") ?? lanBase();
const storeId = opt("loja") ?? process.env["PUSHCUT_LEAD_ALERT_STORE_ID"] ?? process.env["MERCADO_PHONE_STORE_ID"] ?? "00000000-0000-0000-0000-000000000000";
const conversationId = opt("conversa") ?? "00000000-0000-0000-0000-000000000000";
const minutes = Number(opt("minutos") ?? 10);
const now = new Date();
const body = pushcutPayload({
  clientName: flag("sem-nome") ? null : (opt("nome") ?? "Cliente de teste"),
  phone: opt("telefone") ?? "551198765432",
  waitingSince: new Date(now.getTime() - minutes * 60_000),
  now,
  url: conversationLink(base, storeId, conversationId),
  conversationId,
});

console.log(JSON.stringify(body, null, 2));
if (flag("simular")) process.exit(0);

const webhook = process.env["PUSHCUT_LEAD_ALERT_WEBHOOK_URL"]?.trim();
if (!webhook) {
  console.error("\nDefina PUSHCUT_LEAD_ALERT_WEBHOOK_URL no .env (URL do webhook da notificação no app Pushcut).");
  process.exit(1);
}
const r = await fetch(webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
console.log(r.ok ? "\nEnviado ao Pushcut — confira o iPhone." : `\nO Pushcut recusou: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
process.exit(r.ok ? 0 : 1);
