// Mercado Phone → Gestão MLI automático (Supabase Edge Function, chamada a cada 3 min pelo pg_cron — 0052;
// autenticada pelo cabeçalho `x-cron-token`, token guardado no Vault — 0065).
// Lê as vendas concluídas pela API do Mercado Phone (SOMENTE LEITURA) e grava cada venda nova no histórico
// por `mp_auto_import_sale` (mesmo caminho da rotina manual: prévia, cliente, importação, baixa no estoque).
// Segredos (Supabase → Edge Functions → Secrets): MERCADO_PHONE_API_KEY; opcionais MERCADO_PHONE_STORE_ID,
// MERCADO_PHONE_UNIT_ID. Sem chave: responde not_configured e não faz nada.
import { createClient } from "npm:@supabase/supabase-js@2";

const MP_BASE = "https://platform.mercadophone.tech";
const DEFAULT_STORE = "62daf78e-3e80-44f4-bae7-a8c77b38b0be";
const LOOKBACK_DAYS = 10;

type Remote = {
  id: number | null; dataVenda?: string | null; status?: string | null; totalVenda?: number | null;
  vendedorNome?: string | null; clienteNome?: string | null;
  cliente?: { nome?: string | null; telefone?: string | null; celular?: string | null } | null;
  itens?: { produtoId?: number | null; produtoNome?: string | null; quantidade?: number | null; valorUnitario?: number | null; desconto?: number | null }[] | null;
  pagamentos?: { formaPagamentoDescricao?: string | null; valor?: number | null; parcela?: number | null; produtoId?: number | null }[] | null;
};
type Inv = { id: number; nome: string | null; descricao: string | null; aparelhoDescricao: string | null; tipoProdutoDescricao: string | null; imei: string | null; imei2: string | null; serialNumber: string | null; valorCusto: unknown };

const norm = (s: string | null | undefined) => (s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().trim();
const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);
const reais = (c: number) => (c / 100).toFixed(2);
function money(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[^\d,.-]/g, "").replace(/\.(?=.*,)/g, "").replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : null;
}
const todaySP = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

async function mpGet(key: string, unit: string | undefined, path: string, query: Record<string, string | number | boolean>) {
  const url = new URL(path, MP_BASE);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
  const headers: Record<string, string> = { "X-API-Key": key, Accept: "application/json" };
  if (unit) headers["X-Unit-Id"] = unit;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Mercado Phone respondeu ${res.status} em ${path}.`);
  return body as { total: number; items: Record<string, unknown>[] };
}
async function mpAll(key: string, unit: string | undefined, path: string, query: Record<string, string | number | boolean>) {
  const out: Record<string, unknown>[] = [];
  for (let page = 1; page <= 30; page++) {
    const r = await mpGet(key, unit, path, { ...query, page, limit: 300 });
    out.push(...(r.items ?? []));
    if (out.length >= r.total || !r.items?.length) break;
  }
  return out;
}

/**
 * "PIX R$ 1.000,00; CARTAO DE CREDITO R$ 2.000,00 (10x); APARELHO IPHONE 13 R$ 800,00": o formato lido por `parsePayments`
 * (src/lib/sale-form.ts). O histórico guarda até 200 caracteres: se passar, saem os nomes dos aparelhos e, por fim, os valores.
 */
function paymentsText(list: Remote["pagamentos"], inv: Map<number, Inv>): string | null {
  const valid = (list ?? []).filter((p) => cents(p.valor) > 0 && (p.formaPagamentoDescricao ?? "").trim());
  if (!valid.length) return null;
  const brl = (c: number) => `R$ ${String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+$)/g, ".")},${String(c % 100).padStart(2, "0")}`;
  const line = (p: (typeof valid)[number], device: boolean) => {
    const d = device && p.produtoId ? inv.get(p.produtoId) : undefined;
    const name = (d?.aparelhoDescricao || d?.nome || "").replace(/[;+()]|R\$/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
    return [p.formaPagamentoDescricao!.trim(), name, brl(cents(p.valor)), Number(p.parcela) > 1 ? `(${Math.round(Number(p.parcela))}x)` : ""].filter(Boolean).join(" ");
  };
  for (const device of [true, false]) {
    const text = valid.map((p) => line(p, device)).join("; ");
    if (text.length <= 200) return text;
  }
  const forms = [...new Set(valid.map((p) => p.formaPagamentoDescricao!.trim()))];
  return forms.length === 1 ? forms[0]! : `${forms.slice(0, -1).join(", ")} e ${forms.at(-1)}`;
}

/** Venda do Mercado Phone → formato de sale_history_import (o mesmo que a rotina manual grava). */
export function toHistorySale(s: Remote, inv: Map<number, Inv>) {
  const items = [] as Record<string, unknown>[];
  let itemsCents = 0;
  for (const it of s.itens ?? []) {
    const p = it.produtoId ? inv.get(it.produtoId) : undefined;
    const name = (p?.aparelhoDescricao || p?.nome || p?.descricao || it.produtoNome || "Produto").trim();
    const tipo = (p?.tipoProdutoDescricao || "").trim();
    const imei = digits(p?.imei); const imei2 = digits(p?.imei2);
    const isDevice = imei.length === 15 || Boolean(p?.serialNumber);
    const qty = Math.max(1, Math.round(Number(it.quantidade ?? 1)));
    const unit = Math.max(0, cents(it.valorUnitario));
    itemsCents += unit * qty;
    const desc = [tipo, name, imei.length === 15 ? `IMEI: ${imei}` : "", imei2.length === 15 ? `IMEI 2: ${imei2}` : "", it.produtoId ? `Id: ${it.produtoId}` : ""]
      .filter(Boolean).join(" - ");
    const cost = money(p?.valorCusto);
    items.push({
      kind: isDevice ? "aparelho" : "produto", product_type: tipo || null, description: desc,
      imei: imei.length === 15 ? imei : null, condition: null, battery_health: null, quantity: isDevice ? 1 : qty,
      unit_price: reais(unit), unit_cost: cost == null ? null : cost.toFixed(2), stock_entry_date: null, lines: [],
    });
  }
  const discount = Math.max(0, itemsCents - cents(s.totalVenda));
  return {
    source_sale_id: String(s.id),
    sold_on: (s.dataVenda ?? "").slice(0, 10),
    client_name: (s.cliente?.nome || s.clienteNome || "").trim() || "Consumidor final",
    client_phone: s.cliente?.telefone || s.cliente?.celular || null,
    seller_name: s.vendedorNome?.trim() || null,
    channel: null, lead_source: null, payment_method: paymentsText(s.pagamentos, inv),
    discount: reais(discount), review_note: null, items,
  };
}

Deno.serve(async (req) => {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  // Só o pg_cron chama: o token vem do Vault (0065) e é conferido no banco. Sem token válido, nada é lido nem gravado.
  const token = req.headers.get("x-cron-token") ?? "";
  const auth = token ? await admin.rpc("mercado_phone_cron_token_ok", { _token: token }) : null;
  if (auth?.data !== true) {
    if (auth?.error) console.error("mercado-phone-sync auth", auth.error.message);
    return Response.json({ ran: false, reason: "unauthorized" }, { status: 401 });
  }
  const key = Deno.env.get("MERCADO_PHONE_API_KEY");
  if (!key) return Response.json({ ran: false, reason: "not_configured" });
  const storeId = Deno.env.get("MERCADO_PHONE_STORE_ID") || DEFAULT_STORE;
  const unit = Deno.env.get("MERCADO_PHONE_UNIT_ID") || undefined;

  const st = await admin.from("mercado_phone_import_state").select("import_from").eq("store_id", storeId).maybeSingle();
  if (!st.data) return Response.json({ ran: false, reason: "no_state" });
  // Liberação própria (0077, sync_run_at): o caminho antigo pela Netlify segue desligado.
  const claim = await admin.rpc("mercado_phone_sync_claim", { _store_id: storeId, _min_interval: "2 minutes" });
  if (claim.error) { console.error("mercado-phone-sync claim", claim.error.message); return Response.json({ ran: false, reason: "error" }, { status: 500 }); }
  if (!claim.data) return Response.json({ ran: false, reason: "recent" });

  const today = todaySP();
  const from = [st.data.import_from as string, addDays(today, -LOOKBACK_DAYS)].sort().at(-1)!;
  const summary = { at: new Date().toISOString(), from, found: 0, existing: 0, imported: 0, problems: [] as { id: number | null; status: string; motivo: string }[], error: null as string | null };
  const finish = async () => {
    await admin.from("mercado_phone_import_state").update({ last_result: summary, updated_at: new Date().toISOString() }).eq("store_id", storeId);
    // Quem chama recebe só os totais: números de venda e motivos ficam no banco (last_result), lidos pelo app com permissão.
    return Response.json({ ran: true, found: summary.found, existing: summary.existing, imported: summary.imported, problems: summary.problems.length, error: summary.error ? true : false });
  };
  try {
    const sales = (await mpAll(key, unit, "/api/v1/sales", { include_payments: true, dataVendaInicial: from, dataVendaFinal: today, order: "id", direction: "asc" })) as Remote[];
    const done = sales.filter((s) => s.id && norm(s.status) === "CONCLUIDO");
    summary.found = done.length;
    if (!done.length) return finish();
    const have = await admin.from("historical_sales").select("source_sale_id").eq("store_id", storeId).in("source_sale_id", done.map((s) => String(s.id)));
    if (have.error) throw new Error(have.error.message);
    const known = new Set((have.data ?? []).map((r) => r.source_sale_id));
    const todo = done.filter((s) => !known.has(String(s.id)));
    summary.existing = done.length - todo.length;
    if (!todo.length) return finish();

    const inv = new Map<number, Inv>();
    for (const zero of [false, true]) {
      const rows = await mpAll(key, unit, "/api/v1/inventory", zero ? { zero_or_negative_stock: true } : {});
      for (const r of rows) if (typeof r["id"] === "number") inv.set(r["id"] as number, r as unknown as Inv);
    }
    for (const s of todo) {
      const sale = toHistorySale(s, inv);
      if (!sale.items.length) { summary.problems.push({ id: s.id, status: "erro", motivo: "Venda sem itens." }); continue; }
      const r = await admin.rpc("mp_auto_import_sale", { _store_id: storeId, _remote_id: s.id, _sale: sale });
      if (r.error) { summary.problems.push({ id: s.id, status: "erro", motivo: r.error.message.slice(0, 300) }); continue; }
      const status = (r.data as { status: string; motivo?: string }).status;
      if (status === "importada") summary.imported++;
      else if (status === "existente" || status === "duplicada") summary.existing++;
      else summary.problems.push({ id: s.id, status, motivo: (r.data as { motivo?: string }).motivo ?? "Precisa de revisão." });
    }
  } catch (e) {
    summary.error = e instanceof Error ? e.message : String(e);
  }
  return finish();
});
