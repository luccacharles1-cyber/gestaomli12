// Dashboard de vendas no formato do Mercado Phone: projeção do mês e "Últimas vendas realizadas".
// Valores em centavos (inteiros), como no resto do app.

/** Dias do mês de `isoDate` (YYYY-MM-DD) e quantos já passaram, contando o próprio dia. */
export function monthDays(isoDate: string): { elapsed: number; total: number } {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  return { elapsed: d, total: new Date(Date.UTC(y, m, 0)).getUTCDate() };
}

/**
 * Projeção do mês, como no Mercado Phone: o acumulado do mês até hoje dividido pelos dias já
 * passados (hoje incluído) e multiplicado pelos dias do mês. Ex.: R$ 9.460 em 2 dias de dezembro
 * → R$ 146.630. Devolve null quando não há como projetar.
 */
export function monthProjection(monthToDate: number | null, today: string): number | null {
  if (monthToDate == null) return null;
  const { elapsed, total } = monthDays(today);
  if (elapsed <= 0) return null;
  return Math.round((monthToDate / elapsed) * total);
}

/** Percentual de lucro sobre o faturamento (0–100+, uma casa), ou null sem base. */
export function profitPercent(profitCents: number | null, revenueCents: number): number | null {
  if (profitCents == null || revenueCents <= 0) return null;
  return Math.round((profitCents / revenueCents) * 1000) / 10;
}

export type LatestSale = {
  key: string;
  id: string;
  historical: boolean;
  code: string;
  at: number;
  /** Data/hora exibida: horário da venda no Gestão; só o dia no histórico importado. */
  dateLabel: string;
  seller: string;
  client: string;
  products: string;
  itemsCents: number;
  discountCents: number;
  totalCents: number;
  /** null = sem permissão de custo, ou lucro desconhecido (falta custo de algum item). */
  profitCents: number | null;
};

type Money = string | number | null | undefined;
export type GestaoSaleInput = {
  id: string; created_at: string; receipt_number: number | null; seller: string; client: string;
  items_total: Money; discount: Money; total: Money;
  devices: Array<{ label: string; cost: Money | null }>;
  products: Array<{ name: string; quantity: number; unit_cost: Money | null }>;
};
export type HistoricalSaleInput = {
  id: string; sold_on: string; source_sale_id: string | null; seller: string | null; client: string;
  items_total: Money; discount: Money; total: Money;
  items: Array<{ description: string; quantity: number; unit_cost: Money | null }>;
  informedProfit: Money | null;
};

const toC = (v: Money): number => {
  if (v == null || v === "") return 0;
  const s = typeof v === "number" ? v.toFixed(2) : v;
  const neg = s.startsWith("-");
  const [i, d = ""] = s.replace("-", "").split(".");
  const c = Number(i) * 100 + Number((d + "00").slice(0, 2));
  return neg ? -c : c;
};
const qtyLabel = (label: string, q: number) => (q > 1 ? `${label} (${q}x)` : label);

/** Lucro de uma venda do Gestão: total − custo dos aparelhos − custo dos produtos; null se faltar algum custo. */
export function gestaoSaleProfit(s: GestaoSaleInput): number | null {
  if (s.devices.some((d) => d.cost == null) || s.products.some((p) => p.unit_cost == null)) return null;
  return toC(s.total) - s.devices.reduce((a, d) => a + toC(d.cost), 0) - s.products.reduce((a, p) => a + toC(p.unit_cost) * p.quantity, 0);
}

/** Lucro de uma venda importada: o informado; senão total − custos, se todos os itens têm custo (igual ao banco). */
export function historicalSaleProfit(h: HistoricalSaleInput): number | null {
  if (h.informedProfit != null && h.informedProfit !== "") return toC(h.informedProfit);
  if (!h.items.length || h.items.some((i) => i.unit_cost == null)) return null;
  return toC(h.total) - h.items.reduce((a, i) => a + toC(i.unit_cost) * i.quantity, 0);
}

/** Junta vendas do Gestão e do histórico do Mercado Phone, mais recentes primeiro. */
export function latestSales(gestao: GestaoSaleInput[], history: HistoricalSaleInput[], costsAllowed: boolean, limit = 10): LatestSale[] {
  const rows: LatestSale[] = [
    ...gestao.map((s) => ({
      key: `s-${s.id}`, id: s.id, historical: false,
      code: s.receipt_number != null ? `#${s.receipt_number}` : "—",
      at: new Date(s.created_at).getTime(),
      dateLabel: new Date(s.created_at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }),
      seller: s.seller || "—", client: s.client,
      products: [...s.devices.map((d) => d.label), ...s.products.map((p) => qtyLabel(p.name, p.quantity))].join("; ") || "—",
      itemsCents: toC(s.items_total), discountCents: toC(s.discount), totalCents: toC(s.total),
      profitCents: costsAllowed ? gestaoSaleProfit(s) : null,
    })),
    ...history.map((h) => ({
      key: `h-${h.id}`, id: h.id, historical: true,
      code: h.source_sale_id ?? "—",
      at: new Date(`${h.sold_on}T00:00:00-03:00`).getTime(),
      dateLabel: h.sold_on.split("-").reverse().join("/"),
      seller: h.seller || "—", client: h.client,
      products: h.items.map((i) => qtyLabel(i.description, i.quantity)).join("; ") || "—",
      itemsCents: toC(h.items_total), discountCents: toC(h.discount), totalCents: toC(h.total),
      profitCents: costsAllowed ? historicalSaleProfit(h) : null,
    })),
  ];
  // O histórico não tem horário: conta como início do dia, então fica depois das vendas do Gestão
  // do mesmo dia; entre vendas do histórico do mesmo dia, o maior número do Mercado Phone primeiro.
  return rows.sort((a, b) => b.at - a.at || b.code.localeCompare(a.code, "pt-BR", { numeric: true })).slice(0, limit);
}

/** Os últimos `n` meses até o de `today` (mais antigo primeiro), com o intervalo de cada um; o mês atual vai até hoje. */
export function lastMonths(today: string, n: number): Array<{ key: string; label: string; from: string; to: string; partial: boolean }> {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const names = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1));
    const yy = d.getUTCFullYear(), mm = d.getUTCMonth() + 1;
    const key = `${yy}-${String(mm).padStart(2, "0")}`;
    const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    const partial = i === n - 1;
    return { key, label: `${names[mm - 1]}/${String(yy).slice(2)}`, from: `${key}-01`, to: partial ? today : `${key}-${String(last).padStart(2, "0")}`, partial };
  });
}
