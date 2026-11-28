// Mercado Phone → Gestão MLI: converte uma venda lida da API (GET /api/v1/sales?include_payments=true)
// no formato que a função import_mercado_phone_sale grava. Funções puras, sem rede nem chave.
import type { PaymentMethod } from "./sales";

export type MpRemoteSale = {
  id: number | null; dataVenda?: string | null; status?: string | null; totalVenda?: number | null;
  vendedorNome?: string | null; observacao?: string | null;
  cliente?: { nome?: string | null; cpf?: string | null; telefone?: string | null; email?: string | null } | null;
  clienteNome?: string | null;
  itens?: { produtoId?: number | null; produtoNome?: string | null; quantidade?: number | null; valorUnitario?: number | null; desconto?: number | null; valorTotal?: number | null }[] | null;
  pagamentos?: { formaPagamentoDescricao?: string | null; valor?: number | null; parcela?: number | null; produtoId?: number | null }[] | null;
};
export type MpInvLite = { id: number | null; imei: string | null; imei2: string | null; serialNumber: string | null; aparelhoDescricao: string | null; nome: string | null; descricao: string | null; custo?: number | null };

export type ImportPayload = {
  remote_id: number; sold_at: string; total: number; discount: number; notes: string;
  client: { name: string; document: string | null; phone: string | null; email: string | null } | null;
  items: { kind: "device" | "product"; ref: string; name: string; imei1: string | null; imei2: string | null; serial: string | null; quantity: number; unit_price: number; cost: number | null }[];
  payments: { method: PaymentMethod; amount: number; installments: number | null }[];
  trade_in: { ref: string | null; model: string; imei1: string | null; imei2: string | null; value: number } | null;
};
export type MapResult = { kind: "ok"; payload: ImportPayload } | { kind: "ignore"; reason: string } | { kind: "error"; reason: string };

const c = (v: number | null | undefined) => Math.round(Number(v ?? 0) * 100);
const r = (cents: number) => cents / 100;
const norm = (s: string | null | undefined) => (s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().trim();
const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

/** Forma de pagamento do Mercado Phone → Gestão. "APARELHO" é a troca (tratada à parte). */
export function mapPaymentName(name: string | null | undefined): PaymentMethod | "trade_in" {
  const n = norm(name);
  if (n === "APARELHO" || n.includes("TROCA")) return "trade_in";
  if (n.includes("PIX")) return "pix";
  if (n.includes("DINHEIRO") || n === "ESPECIE") return "dinheiro";
  if (n.includes("DEBITO")) return "cartao_debito";
  if (n.includes("CREDITO") || n.includes("CARTAO")) return "cartao_credito";
  return "outro"; // financeiras (INFINITY, LEANSPAY…), boleto etc.: o nome original vai nas observações
}

/** "2026-11-28 12:17:00" (horário de São Paulo) → ISO com fuso. */
export function remoteDateToIso(s: string | null | undefined): string {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2})?/.exec(s ?? "");
  return m ? `${m[1]}T${m[2]}${m[3] ?? ":00"}-03:00` : new Date().toISOString();
}

export function mapRemoteSale(sale: MpRemoteSale, inventory: Map<number, MpInvLite>): MapResult {
  if (!sale.id) return { kind: "error", reason: "Venda sem id." };
  if (norm(sale.status) !== "CONCLUIDO") return { kind: "ignore", reason: `Status "${sale.status ?? "—"}" no Mercado Phone (só vendas concluídas entram).` };
  const items: ImportPayload["items"] = [];
  const gifts: string[] = [];
  let itemsCents = 0, discCents = 0;
  for (const it of sale.itens ?? []) {
    const inv = it.produtoId ? inventory.get(it.produtoId) : undefined;
    const name = (inv?.aparelhoDescricao || inv?.nome || inv?.descricao || it.produtoNome || "Produto").trim();
    const qty = Math.max(1, Math.round(Number(it.quantidade ?? 1)));
    const unit = c(it.valorUnitario);
    const isDevice = Boolean(digits(inv?.imei).length >= 14);
    if (unit <= 0) {
      if (isDevice) return { kind: "error", reason: `${name}: aparelho com valor zerado no Mercado Phone.` };
      gifts.push(`${qty}x ${name}`); continue; // brinde: não entra como item (preço precisa ser > 0)
    }
    if (isDevice && qty !== 1) return { kind: "error", reason: `${name}: aparelho com quantidade ${qty}.` };
    items.push({
      kind: isDevice ? "device" : "product", ref: `mp:${it.produtoId ?? name}`, name,
      imei1: isDevice ? digits(inv?.imei) : null, imei2: isDevice ? digits(inv?.imei2) || null : null, serial: inv?.serialNumber ?? null,
      quantity: qty, unit_price: r(unit), cost: inv?.custo ?? null,
    });
    itemsCents += unit * qty;
    discCents += c(it.desconto);
  }
  if (!items.length) return { kind: "error", reason: "Venda sem itens com valor." };
  const totalCents = c(sale.totalVenda);
  if (itemsCents - discCents !== totalCents) discCents = itemsCents - totalCents; // desconto no total da venda
  if (discCents < 0) return { kind: "error", reason: `Total da venda (${r(totalCents)}) maior que a soma dos itens (${r(itemsCents)}).` };

  const payments: ImportPayload["payments"] = [];
  const others: string[] = [];
  let tradeCents = 0; let tradeRef: number | null = null;
  for (const p of sale.pagamentos ?? []) {
    const amt = c(p.valor);
    if (amt <= 0) continue;
    const m = mapPaymentName(p.formaPagamentoDescricao);
    if (m === "trade_in") { tradeCents += amt; tradeRef = p.produtoId ?? tradeRef; continue; }
    if (m === "outro") others.push(p.formaPagamentoDescricao ?? "Outro");
    payments.push({ method: m, amount: r(amt), installments: p.parcela && p.parcela > 1 ? p.parcela : null });
  }
  const paid = payments.reduce((a, p) => a + c(p.amount), 0) + tradeCents;
  if (paid > totalCents) return { kind: "error", reason: `Pagamentos (${r(paid)}) maiores que o total (${r(totalCents)}).` };
  const tInv = tradeRef ? inventory.get(tradeRef) : undefined;

  const cl = sale.cliente;
  const clientName = (cl?.nome || sale.clienteNome || "").trim();
  const notes = [
    `Importada do Mercado Phone (venda nº ${sale.id}).`,
    sale.vendedorNome ? `Vendedor no Mercado Phone: ${sale.vendedorNome}.` : "",
    others.length ? `Formas lançadas como "Outro": ${[...new Set(others)].join(", ")}.` : "",
    gifts.length ? `Brindes sem valor: ${gifts.join(", ")}.` : "",
    sale.observacao ? `Obs.: ${sale.observacao}` : "",
  ].filter(Boolean).join(" ");
  return {
    kind: "ok",
    payload: {
      remote_id: sale.id, sold_at: remoteDateToIso(sale.dataVenda), total: r(totalCents), discount: r(discCents), notes,
      client: clientName ? { name: clientName, document: digits(cl?.cpf) || null, phone: cl?.telefone || null, email: cl?.email || null } : null,
      items, payments,
      trade_in: tradeCents > 0 ? { ref: tradeRef ? `mp:${tradeRef}` : null, model: (tInv?.aparelhoDescricao || tInv?.nome || "Aparelho recebido na troca").trim(), imei1: digits(tInv?.imei) || null, imei2: digits(tInv?.imei2) || null, value: r(tradeCents) } : null,
    },
  };
}
