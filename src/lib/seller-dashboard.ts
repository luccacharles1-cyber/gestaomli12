// Minhas vendas — funções puras. Os dados vêm de seller_sales (banco): só as vendas da pessoa,
// do PDV do Gestão e do histórico do Mercado Phone, sem custo, lucro ou caixa.
import { toCents } from "./money";

export type SaleLine = { kind: "aparelho" | "acessorio"; name: string | null; detail: string | null; qty: number; price: number | string | null };

export type SellerSale = {
  origin: "gestao" | "mercado_phone";
  id: string;
  day: string;
  number: string | null;
  client: string;
  total: number | string;
  items: number;
  description: string | null;
  lines?: SaleLine[];
};

export type SellerSalesResult = {
  email: string | null;
  mp_seller_name: string | null;
  count: number;
  revenue: number | string;
  items: number;
  by_day: { day: string; count: number; revenue: number | string }[];
  sales: SellerSale[];
  leads_claimed: number;
  deals_won: number;
};

export type PeriodKey = "hoje" | "7d" | "mes" | "mes-anterior";
export const PERIOD_LABEL: Record<PeriodKey, string> = { hoje: "Hoje", "7d": "7 dias", mes: "Este mês", "mes-anterior": "Mês passado" };

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** Intervalo (datas locais da loja) do período escolhido, a partir de hoje (YYYY-MM-DD). */
export function periodRange(key: PeriodKey, today: string): { from: string; to: string } {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  if (key === "hoje") return { from: today, to: today };
  if (key === "7d") {
    const t = new Date(Date.UTC(y, m - 1, d - 6));
    return { from: iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()), to: today };
  }
  if (key === "mes") return { from: iso(y, m, 1), to: today };
  const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
  const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  return { from: iso(py, pm, 1), to: iso(py, pm, last) };
}

/** Totais em centavos (dinheiro somado como inteiro, como no resto do app). */
export function summary(r: SellerSalesResult) {
  const revenue = r.sales.length === r.count ? r.sales.reduce((s, x) => s + toCents(x.total), 0) : toCents(r.revenue);
  return { count: r.count, revenueCents: revenue, ticketCents: r.count ? Math.round(revenue / r.count) : 0, items: r.items };
}

/** Uma barra por dia do intervalo (dias sem venda aparecem zerados). */
export function dailySeries(r: SellerSalesResult, from: string, to: string): { day: string; label: string; revenue: number; count: number }[] {
  const byDay = new Map(r.by_day.map((d) => [d.day, d]));
  const out: { day: string; label: string; revenue: number; count: number }[] = [];
  const [fy, fm, fd] = from.split("-").map(Number) as [number, number, number];
  for (let i = 0; i < 400; i++) {
    const t = new Date(Date.UTC(fy, fm - 1, fd + i));
    const day = iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
    if (day > to) break;
    const hit = byDay.get(day);
    out.push({ day, label: `${day.slice(8, 10)}/${day.slice(5, 7)}`, revenue: hit ? toCents(hit.revenue) / 100 : 0, count: hit?.count ?? 0 });
  }
  return out;
}

/** Descrição curta do que foi vendido: sem IMEI/serial e sem o prefixo de categoria do Mercado Phone. */
export function shortDescription(desc: string | null): string {
  if (!desc) return "—";
  return desc
    .replace(/\s*-\s*IMEI(\s*2)?\s*:\s*[\dA-Za-z]+/gi, "")
    .replace(/\s*-\s*(N[ºo°.]?\s*)?S[ée]rie\s*:\s*[\dA-Za-z]+/gi, "")
    .replace(/(^|,\s*)(\d+x\s+)?(Celular|Acess[óo]rio|Produto)\s*-\s*/gi, "$1$2")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// Prefixos de categoria que o Mercado Phone põe antes do nome ("Acessorios - CAPA…", "CARREGADOR - CABO…").
const CATEGORY_PREFIX = /^(Celular|Acess[óo]rios?|Carregador(es)?|Fones?|iPad|IP Recondicionado|Produtos?|Rel[óo]gios?|Notebooks?|Caixa de som)\s*-\s*/i;
const CONDITION = /^(novo|seminovo|semi-novo|usado|vitrine|recondicionado|lacrado)$/i;
const STORAGE = /^\d+\s?(GB|TB)$/i;

/** Nome e detalhe legíveis de um item vendido: sem categoria, código interno do Mercado Phone, IMEI ou marca. */
export function cleanLine(line: SaleLine): { name: string; detail: string | null } {
  let raw = (line.name ?? "").trim().replace(/\s*-\s*Id:\s*\d+\s*$/i, "").replace(CATEGORY_PREFIX, "");
  if (line.kind === "aparelho" && /\s-\s/.test(raw)) {
    // Descrição longa do Mercado Phone: "IPHONE 18 PRO MAX - IMEI: … - IMEI 2: … - NOVO - 256GB - AZUL - APPLE".
    const parts = raw.split(/\s+-\s+/).map((p) => p.trim()).filter(Boolean);
    const model = parts.shift() ?? "";
    const rest = parts.filter((p) => !/^IMEI/i.test(p) && !/^S[ée]rie/i.test(p) && !/^apple$/i.test(p));
    const storage = rest.find((p) => STORAGE.test(p));
    const condition = rest.find((p) => CONDITION.test(p));
    const color = rest.filter((p) => p !== storage && p !== condition);
    raw = [model, storage].filter(Boolean).join(" ");
    const detail = [...color, condition?.toLowerCase()].filter(Boolean).join(" · ");
    return { name: raw, detail: tidyDetail(line.detail) ?? (detail || null) };
  }
  return { name: raw.replace(/\s{2,}/g, " ") || "Item sem nome", detail: tidyDetail(line.detail) };
}

/** Condição em minúsculas, como no resto do app ("SEMINOVO · bateria 91%" → "seminovo · bateria 91%"). */
function tidyDetail(detail: string | null): string | null {
  return detail ? detail.replace(/\b(NOVO|SEMINOVO|SEMI-NOVO|USADO|VITRINE|RECONDICIONADO|LACRADO)\b/g, (m) => m.toLowerCase()) : null;
}

export type SoldItem = { name: string; qty: number; revenueCents: number; gifts: number };

/** Aparelhos e acessórios vendidos no período, agrupados pelo nome, do mais vendido para o menos. */
export function soldItems(sales: SellerSale[]): { devices: SoldItem[]; accessories: SoldItem[] } {
  const groups = { aparelho: new Map<string, SoldItem>(), acessorio: new Map<string, SoldItem>() };
  for (const sale of sales) for (const line of sale.lines ?? []) {
    const { name } = cleanLine(line);
    const key = name.toUpperCase();
    const map = groups[line.kind === "aparelho" ? "aparelho" : "acessorio"];
    const cur = map.get(key) ?? { name, qty: 0, revenueCents: 0, gifts: 0 };
    const qty = Number(line.qty) || 1;
    const price = toCents(line.price ?? 0);
    cur.qty += qty;
    cur.revenueCents += price * qty;
    if (price === 0) cur.gifts += qty;
    map.set(key, cur);
  }
  const sort = (m: Map<string, SoldItem>) => [...m.values()].sort((a, b) => b.qty - a.qty || b.revenueCents - a.revenueCents || a.name.localeCompare(b.name));
  return { devices: sort(groups.aparelho), accessories: sort(groups.acessorio) };
}
