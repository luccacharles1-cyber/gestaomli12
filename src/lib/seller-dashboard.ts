// Minhas vendas — funções puras. Os dados vêm de seller_sales (banco): só as vendas da pessoa,
// do PDV do Gestão e do histórico do Mercado Phone, sem custo, lucro ou caixa.
import { toCents } from "./money";

export type SellerSale = {
  origin: "gestao" | "mercado_phone";
  id: string;
  day: string;
  number: string | null;
  client: string;
  total: number | string;
  items: number;
  description: string | null;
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
