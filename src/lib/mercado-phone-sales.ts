// Montagem da venda para o Mercado Phone (POST /api/v1/sales) — funções puras, sem rede nem chave.
// Formato conferido numa venda real lida pela API (GET /api/v1/sales?include_payments=true):
//   itens:      { produtoId, quantidade, valorUnitario, desconto, valorTotal }   (produtoId = id do item no estoque)
//   pagamentos: { formaPagamentoId, valor, parcela }

import type { PaymentMethod } from "./sales";

export type MpPaymentMethod = { id: number; name: string };
export type MpStockItem = { id: number | null; imei: string | null; imei2: string | null; quantidade: number | null; sku?: string | null; codigoProduto?: string | null };

export type GestaoSale = {
  id: string; receiptNumber: number | null; createdAt: string; total: number; discount: number; tradeInValue: number;
  devices: { deviceId: string; imei1: string | null; imei2: string | null; price: number; label: string }[];
  products: { accessoryId: string; sku: string | null; name: string; quantity: number; unitPrice: number }[];
  payments: { method: PaymentMethod; amount: number; installments: number | null }[];
  client: { name: string; document: string | null; whatsapp: string | null } | null;
};

export type MpSalePayload = {
  dataVenda: string; status: "concluido"; totalVenda: number; clienteId?: number; observacao: string;
  itens: { produtoId: number; quantidade: number; valorUnitario: number; desconto: number; valorTotal: number }[];
  pagamentos: { formaPagamentoId: number; valor: number; parcela: number | null }[];
};

export type BuildResult = { ok: true; payload: MpSalePayload } | { ok: false; problems: string[] };

const cents = (v: number) => Math.round(v * 100);
const reais = (c: number) => c / 100;
const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

/** Marca única da venda do Gestão MLI no Mercado Phone: usada para conferir o registro remoto antes de reenviar. */
export const saleMarker = (saleId: string) => `[mli:${saleId}]`;

/** Encontra no estoque do Mercado Phone o item do aparelho pelo IMEI (1 ou 2). */
export function findStockItem(stock: MpStockItem[], imeis: Array<string | null>): MpStockItem | undefined {
  const wanted = imeis.map(digits).filter((x) => x.length >= 14);
  if (!wanted.length) return undefined;
  return stock.find((s) => [s.imei, s.imei2].map(digits).some((x) => x && wanted.includes(x)));
}

/** Situação de cada aparelho antes de finalizar: encontrado e com saldo no Mercado Phone? */
export function checkDevices(stock: MpStockItem[], devices: { deviceId: string; imei1: string | null; imei2: string | null; label: string }[]) {
  return devices.map((d) => {
    const it = findStockItem(stock, [d.imei1, d.imei2]);
    const problem = !it ? "não encontrado no estoque do Mercado Phone pelo IMEI" : (it.quantidade ?? 0) < 1 ? "sem saldo no estoque do Mercado Phone" : null;
    return { deviceId: d.deviceId, label: d.label, produtoId: it?.id ?? null, ok: !problem, problem };
  });
}

/** Distribui o desconto da venda entre os itens, em centavos, proporcional ao valor (o resto vai no último item com valor, nunca em brinde). */
export function distributeDiscount(lineCents: number[], discountCents: number): number[] {
  const total = lineCents.reduce((a, b) => a + b, 0);
  if (!total || discountCents <= 0) return lineCents.map(() => 0);
  const parts = lineCents.map((c) => Math.floor((c * discountCents) / total));
  parts[lineCents.reduce((last, c, i) => (c > 0 ? i : last), 0)]! += discountCents - parts.reduce((a, b) => a + b, 0);
  return parts;
}

const DEFAULT_NAMES: Record<string, string[]> = {
  pix: ["PIX"], dinheiro: ["DINHEIRO"], cartao_credito: ["CARTAO DE CREDITO", "CARTÃO DE CRÉDITO", "CREDITO"],
  cartao_debito: ["CARTAO DE DEBITO", "CARTÃO DE DÉBITO", "DEBITO"], crediario: ["CREDIARIO", "CREDIÁRIO"], trade_in: ["APARELHO"], outro: [],
};
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().trim();

/**
 * Forma de pagamento do Mercado Phone para cada forma do Gestão. `overrides` (MERCADO_PHONE_PAYMENT_MAP)
 * vence; senão, nome igual ao cadastrado na loja. Sem correspondência = null (a venda não é enviada).
 */
export function resolvePaymentMethod(method: string, methods: MpPaymentMethod[], overrides: Record<string, number> = {}): number | null {
  if (overrides[method]) return overrides[method]!;
  const names = (DEFAULT_NAMES[method] ?? []).map(norm);
  return methods.find((m) => names.includes(norm(m.name)))?.id ?? null;
}

const PAY_LABEL: Record<string, string> = { pix: "Pix", dinheiro: "Dinheiro", cartao_credito: "Cartão de crédito", cartao_debito: "Cartão de débito", crediario: "Crediário próprio", outro: "Outro", trade_in: "Aparelho na troca" };

/** Data da venda em São Paulo no formato aceito pela API (aaaa-mm-dd hh:mm). */
export function mpDate(iso: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p["year"]}-${p["month"]}-${p["day"]} ${p["hour"]}:${p["minute"]}`;
}

export function buildSalePayload(sale: GestaoSale, ctx: { stock: MpStockItem[]; methods: MpPaymentMethod[]; overrides?: Record<string, number>; clienteId?: number | null }): BuildResult {
  const problems: string[] = [];
  const lines: { produtoId: number; quantidade: number; unitCents: number }[] = [];
  for (const d of sale.devices) {
    const it = findStockItem(ctx.stock, [d.imei1, d.imei2]);
    if (!it?.id) { problems.push(`${d.label}: não encontrado no estoque do Mercado Phone pelo IMEI.`); continue; }
    lines.push({ produtoId: it.id, quantidade: 1, unitCents: cents(d.price) });
  }
  for (const p of sale.products) {
    const it = p.sku ? ctx.stock.find((s) => s.sku === p.sku || s.codigoProduto === p.sku) : undefined;
    if (!it?.id) { problems.push(`${p.name}: produto sem vínculo com o Mercado Phone (informe no Gestão o mesmo SKU/código do Mercado Phone).`); continue; }
    lines.push({ produtoId: it.id, quantidade: p.quantity, unitCents: cents(p.unitPrice) });
  }
  const pays: MpSalePayload["pagamentos"] = [];
  const allPays = [...sale.payments.map((p) => ({ ...p, method: p.method as string })), ...(sale.tradeInValue > 0 ? [{ method: "trade_in", amount: sale.tradeInValue, installments: null }] : [])];
  for (const p of allPays) {
    const id = resolvePaymentMethod(p.method, ctx.methods, ctx.overrides);
    if (!id) { problems.push(`Forma de pagamento "${PAY_LABEL[p.method] ?? p.method}" sem correspondência no Mercado Phone.`); continue; }
    pays.push({ formaPagamentoId: id, valor: reais(cents(p.amount)), parcela: p.installments && p.installments > 1 ? p.installments : null });
  }
  if (problems.length) return { ok: false, problems };

  const lineCents = lines.map((l) => l.unitCents * l.quantidade);
  const disc = distributeDiscount(lineCents, cents(sale.discount));
  const itens = lines.map((l, i) => ({ produtoId: l.produtoId, quantidade: l.quantidade, valorUnitario: reais(l.unitCents), desconto: reais(disc[i]!), valorTotal: reais(lineCents[i]! - disc[i]!) }));
  const totalCents = cents(sale.total);
  const itensCents = itens.reduce((a, i) => a + cents(i.valorTotal), 0);
  const paysCents = pays.reduce((a, p) => a + cents(p.valor), 0);
  if (itensCents !== totalCents) return { ok: false, problems: [`Soma dos itens (${reais(itensCents)}) diferente do total da venda (${reais(totalCents)}).`] };
  if (paysCents !== totalCents) return { ok: false, problems: [`Soma dos pagamentos (${reais(paysCents)}) diferente do total da venda (${reais(totalCents)}).`] };

  const who = sale.client && !ctx.clienteId ? ` Cliente: ${sale.client.name}.` : "";
  return {
    ok: true,
    payload: {
      dataVenda: mpDate(sale.createdAt), status: "concluido", totalVenda: reais(totalCents),
      ...(ctx.clienteId ? { clienteId: ctx.clienteId } : {}),
      observacao: `Venda nº ${sale.receiptNumber ?? "—"} do Gestão MLI.${who} ${saleMarker(sale.id)}`,
      itens, pagamentos: pays,
    },
  };
}

/** Procura, nas vendas remotas, a que carrega a marca desta venda (conferência antes de reenviar). */
export function findRemoteByMarker(remote: { id: number | null; observacao?: string | null }[], saleId: string): number | null {
  const m = saleMarker(saleId);
  return remote.find((r) => (r.observacao ?? "").includes(m))?.id ?? null;
}
