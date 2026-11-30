import { formatBRL, toCents } from "./money";
import { TZ } from "./format";

export type ReportSale = { id: string; created_at: string; receipt_number: number | null; seller_id: string | null; status: string; total: number; trade_in_value: number; amount_received: number; balance: number };
export type ReportItem = { sale_id: string; device_id: string; model: string; storage: string | null; cost: number | null; quantity?: number; unitPrice?: number; subtotal?: number };
export type ReportEntry = { sale_id: string | null; contract_id: string | null; method: string | null; kind: string; status: string; paid_amount: number; is_refund: boolean; reversal_of: string | null };
export type ReportPayment = { sale_id: string; method: string; amount: number };
/** Venda importada do Mercado Phone (histórico): sem custo, sem recebimentos e sem usuário vendedor. */
export type ReportHistorySale = { id: string; sold_on: string; total: number; seller_name: string | null; items: Array<{ description: string; quantity: number; unit_price: number }> };
export type ReportOrigin = "todas" | "gestao" | "mercado_phone";

export function reportRange(period: string, from: string, to: string, now = new Date()) {
  const today = now.toLocaleDateString("en-CA", { timeZone: TZ });
  let start = from, end = to;
  if (period === "hoje") start = end = today;
  else if (period === "7d") { start = new Date(new Date(`${today}T12:00:00-03:00`).getTime() - 6 * 86400000).toLocaleDateString("en-CA", { timeZone: TZ }); end = today; }
  else if (period !== "custom") { start = `${today.slice(0, 7)}-01`; end = today; }
  if (![start, end].every(d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d))) || start > end) throw new Error("Informe um período válido; o início deve ser anterior ao fim.");
  return { from: start, to: end, gte: `${start}T00:00:00-03:00`, lte: `${end}T23:59:59.999-03:00` };
}

export function salesReport(sales: ReportSale[], items: ReportItem[], entries: ReportEntry[], payments: ReportPayment[], costsAllowed: boolean, financeAllowed: boolean, seller = "", model = "", history: ReportHistorySale[] = [], origin: ReportOrigin = "todas") {
  const gestaoRows = (origin === "mercado_phone" ? [] : sales).filter(s => (!seller || s.seller_id === seller) && (!model || items.some(i => i.sale_id === s.id && i.model === model))).map(s => {
    // Model filters select whole sales, not fragments: discounts and totals remain consistent.
    const devices = items.filter(i => i.sale_id === s.id);
    const paid = entries.filter(e => e.sale_id === s.id && e.status === "pago" && !e.reversal_of);
    const creditPaid = paid.filter(e => e.kind === "entrada" && e.contract_id).reduce((sum,e) => sum + toCents(e.paid_amount), 0);
    const cardAccepted = payments.filter(p => p.sale_id === s.id && ["cartao_credito", "cartao_debito"].includes(p.method)).reduce((sum,p) => sum + toCents(p.amount), 0);
    const cardPaid = paid.filter(e => !e.contract_id && e.kind === "entrada" && ["cartao_credito", "cartao_debito"].includes(e.method ?? "")).reduce((sum,e) => sum + toCents(e.paid_amount),0);
    const refunded = paid.filter(e => e.kind === "saida" && e.is_refund).reduce((sum,e) => sum + toCents(e.paid_amount),0);
    const active = s.status === "concluida";
    const revenue = active ? toCents(s.total) : 0;
    const missingCosts = costsAllowed && active ? devices.filter(i => i.cost == null).map(i => `${i.model}${i.storage ? ` ${i.storage}` : ""}`) : [];
    return { id:s.id, origin:"gestao" as const, sellerName:null as string | null, date:s.created_at, number:s.receipt_number, sellerId:s.seller_id, status:s.status, devices:devices.map(i => `${i.quantity ? `${i.quantity}x ` : ""}${i.model}${i.storage ? ` ${i.storage}` : ""}${i.unitPrice != null ? ` · ${formatBRL(i.unitPrice)} un. · Subtotal: ${formatBRL(i.subtotal ?? 0)}` : ""}`), count:active ? devices.reduce((sum,i)=>sum+(i.quantity ?? 1),0) : 0, revenue, tradeIn:toCents(s.trade_in_value), received:financeAllowed ? toCents(s.amount_received) + creditPaid - cardAccepted + cardPaid - refunded : null, pending:financeAllowed ? (active ? Math.max(0,toCents(s.balance) - creditPaid) : 0) : null, profit:costsAllowed && active ? revenue - devices.reduce((sum,i) => sum + toCents(i.cost) * (i.quantity ?? 1),0) : null, missingCosts };
  });
  // O filtro de vendedor usa usuários do Gestão; o histórico só tem o nome do vendedor, então fica de fora quando há filtro.
  const historyRows = (origin === "gestao" || seller ? [] : history).filter(h => !model || h.items.some(i => i.description === model)).map(h => ({
    id:h.id, origin:"mercado_phone" as const, sellerName:h.seller_name, date:`${h.sold_on}T12:00:00-03:00`, number:null as number | null, sellerId:null as string | null, status:"concluida",
    devices:h.items.map(i => `${i.quantity > 1 ? `${i.quantity}x ` : ""}${i.description} · ${formatBRL(i.unit_price)}`), count:h.items.reduce((sum,i)=>sum+i.quantity,0),
    revenue:toCents(h.total), tradeIn:0, received:null as number | null, pending:null as number | null, profit:null as number | null, missingCosts:[] as string[],
  }));
  const rows = [...gestaoRows, ...historyRows].sort((a,b) => Date.parse(b.date) - Date.parse(a.date));
  const completed = rows.filter(r => r.status === "concluida");
  const gestaoCompleted = completed.filter(r => r.origin === "gestao");
  const historyCompleted = completed.filter(r => r.origin === "mercado_phone");
  const revenue = completed.reduce((sum,r) => sum+r.revenue,0);
  // Lucro e margem só com vendas do Gestão: o histórico importado não tem custo.
  const gestaoRevenue = gestaoCompleted.reduce((sum,r) => sum+r.revenue,0);
  const profit = costsAllowed ? gestaoCompleted.reduce((sum,r) => sum+(r.profit ?? 0),0) : null;
  const sellerKey = (r: (typeof rows)[number]) => r.origin === "gestao" ? r.sellerId : `mp:${(r.sellerName ?? "").toLocaleUpperCase("pt-BR")}`;
  return { rows, summary: { revenue, sales:completed.length, devices:completed.reduce((sum,r) => sum+r.count,0), ticket:completed.length ? Math.round(revenue/completed.length) : 0, profit, margin:profit != null && gestaoRevenue ? profit/gestaoRevenue*100 : null, incomplete:gestaoCompleted.filter(r => r.missingCosts.length).length, historySales:historyCompleted.length, historyRevenue:historyCompleted.reduce((sum,r) => sum+r.revenue,0) }, sellers: [...new Set(completed.map(sellerKey))].map(id=>{ const mine = completed.filter(r=>sellerKey(r)===id); const first = mine[0]!; return {id, name:first.origin === "mercado_phone" ? `${first.sellerName || "Vendedor não informado"} (Mercado Phone)` : null, devices:mine.reduce((sum,r)=>sum+r.count,0), revenue:mine.reduce((sum,r)=>sum+r.revenue,0)}; }) };
}