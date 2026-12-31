/** Regras puras das ações da lista de Vendas (valores em centavos). */
import { toCents, formatCents, parseBRLToCents } from "./money";
import { DEVICE_METHOD, parsePayments } from "./sale-form";
import { formatDate } from "./format";
import type { ReceiptDoc } from "./receipt-document";

export type SaleKind = "gestao" | "mercado_phone" | "mercado_phone_cancelada";
/** Uma linha da lista: venda do Gestão, venda importada do Mercado Phone ou importada já cancelada. */
export type SaleListRow = {
  kind: SaleKind;
  id: string;
  code: string;
  client: string;
  seller: string;
  /** AAAA-MM-DD no horário de São Paulo. */
  day: string;
  when: string;
  type: string;
  totalCents: number;
  balanceCents: number;
  status: "concluida" | "cancelada";
  /** Só números. */
  document: string;
  imeis: string[];
  payments: string[];
  model: SaleModel;
  note: string;
  /** Cópia cancelada de venda do Mercado Phone que já está no histórico: só aparece em "Canceladas". */
  replaced: boolean;
};
export type SaleModel = "normal" | "upgrade";
export type SaleFilters = { search: string; from: string; to: string; status: string; seller: string; type: string; payment: string; model: string; client: string; document: string; code: string; value: string; note: string; imei: string; origin: string };
export const ALL = "todas";
/** Como no Mercado Phone, a lista abre nas concluídas de todo o período. */
export const EMPTY_FILTERS: SaleFilters = { search: "", from: "", to: "", status: "concluida", seller: ALL, type: ALL, payment: ALL, model: ALL, client: "", document: "", code: "", value: "", note: "", imei: "", origin: ALL };

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const digits = (s: string) => s.replace(/\D/g, "");
/** Busca única: cliente, código, CPF ou IMEI. */
function matchesSearch(r: SaleListRow, search: string): boolean {
  const q = norm(search);
  if (!q) return true;
  if (norm(r.client).includes(q) || r.code.includes(q)) return true;
  const n = /[a-z]/.test(q) ? "" : digits(q);
  return !!n && (r.code.includes(n) || r.document.includes(n) || r.imeis.some((i) => i.includes(n)));
}
export function filterSales(rows: SaleListRow[], f: SaleFilters): SaleListRow[] {
  const cents = f.value.trim() ? parseBRLToCents(/^\D*\d{1,3}(\.\d{3})+$/.test(f.value.trim()) ? f.value.replace(/\./g, "") : f.value) : null;
  const doc = digits(f.document), imei = digits(f.imei);
  return rows.filter(
    (r) =>
      (f.status === ALL ? !r.replaced : r.status === f.status) &&
      matchesSearch(r, f.search) &&
      (!f.from || r.day >= f.from) &&
      (!f.to || r.day <= f.to) &&
      (f.seller === ALL || norm(r.seller) === norm(f.seller)) &&
      (f.type === ALL || norm(r.type) === norm(f.type)) &&
      (f.payment === ALL || r.payments.includes(f.payment)) &&
      (f.model === ALL || r.model === f.model) &&
      norm(r.client).includes(norm(f.client)) &&
      (!f.document.trim() || (!!doc && r.document.includes(doc))) &&
      r.code.includes(f.code.trim()) &&
      (!f.value.trim() || r.totalCents === cents) &&
      norm(r.note).includes(norm(f.note)) &&
      (!f.imei.trim() || (!!imei && r.imeis.some((i) => i.includes(imei)))) &&
      (f.origin === ALL || (f.origin === "gestao") === (r.kind === "gestao")),
  );
}

const TEXT_PAYMENT_LABEL: Record<string, string> = { PIX: "Pix", DINHEIRO: "Dinheiro", "CARTAO DE CREDITO": "Cartão de crédito", "CARTAO DE DEBITO": "Cartão de débito", CREDIARIO: "Crediário próprio", OUTRO: "Outro" };
/** Formas de pagamento e modelo de uma venda importada, lidos do texto do Mercado Phone. */
export function importedPayments(text: string | null): { payments: string[]; model: SaleModel } {
  const list = parsePayments(text ?? "");
  return {
    payments: [...new Set(list.filter((p) => p.method !== DEVICE_METHOD).map((p) => TEXT_PAYMENT_LABEL[p.method] ?? p.method))],
    model: list.some((p) => p.method === DEVICE_METHOD) ? "upgrade" : "normal",
  };
}

/** Texto que o Excel não interpreta como fórmula. */
const safe = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
export const EXPORT_HEADER = ["Cód.", "Cliente", "Vendedor", "Data da venda", "Tipo de venda", "Valor (R$)", "Status", "Origem"];
export const exportRows = (rows: SaleListRow[]): Array<Array<string | number>> =>
  rows.map((r) => [safe(r.code), safe(r.client), safe(r.seller), formatDate(r.day), safe(r.type), r.totalCents / 100, r.status === "concluida" ? "Concluída" : "Cancelada", r.kind === "gestao" ? "Gestão MLI" : "Mercado Phone"]);
export function toCsv(rows: SaleListRow[]): string {
  const cell = (v: string | number) => `"${(typeof v === "number" ? v.toFixed(2).replace(".", ",") : v).replace(/"/g, '""')}"`;
  return "\ufeff" + [EXPORT_HEADER, ...exportRows(rows)].map((l) => l.map(cell).join(";")).join("\r\n");
}

export function toXml(rows: SaleListRow[]): string {
  const tags = ["codigo", "cliente", "vendedor", "data", "tipo", "valor", "status", "origem"];
  const esc = (v: string | number) => (typeof v === "number" ? v.toFixed(2) : v).replace(/\p{Cc}/gu, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const body = rows.map((r) => [r.code, r.client, r.seller, r.day, r.type, r.totalCents / 100, r.status === "concluida" ? "Concluída" : "Cancelada", r.kind === "gestao" ? "Gestão MLI" : "Mercado Phone"]
    .map((v, i) => `<${tags[i]}>${esc(v)}</${tags[i]}>`).join(""));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<vendas>\n${body.map((l) => `  <venda>${l}</venda>`).join("\n")}\n</vendas>\n`;
}
/** Relatório em A4 deitado, com o total das concluídas no fim. */
export async function salesPdf(rows: SaleListRow[], title: string) {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "landscape" });
  const cols: Array<[string, number]> = [["Cód.", 22], ["Cliente", 82], ["Vendedor", 38], ["Data", 24], ["Tipo de venda", 50], ["Valor (R$)", 28], ["Status", 25]];
  let y = 0;
  const line = (cells: string[], bold: boolean) => {
    pdf.setFont("helvetica", bold ? "bold" : "normal");
    let x = 14;
    cells.forEach((c, i) => {
      const w = cols[i]![1], right = i === 5;
      let t = c;
      while (t && pdf.getTextWidth(t) > w - 3) t = t.slice(0, -1);
      pdf.text(t, right ? x + w - 4 : x, y, right ? { align: "right" } : {});
      x += w;
    });
    y += 6;
  };
  const head = () => { pdf.setFontSize(13); pdf.setFont("helvetica", "bold"); pdf.text(title, 14, 14); pdf.setFontSize(9); y = 23; line(cols.map((c) => c[0]), true); pdf.line(14, y - 4, 283, y - 4); };
  head();
  for (const r of rows) {
    if (y > 196) { pdf.addPage(); head(); }
    line([r.code, r.client, r.seller, formatDate(r.day), r.type, formatCents(r.totalCents).replace(/^R\$\s*/, ""), r.status === "concluida" ? "Concluída" : "Cancelada"], false);
  }
  if (y > 196) { pdf.addPage(); head(); }
  pdf.setFont("helvetica", "bold");
  pdf.text(`${rows.length} vendas · ${formatCents(rows.reduce((a, r) => a + (r.status === "concluida" ? r.totalCents : 0), 0))} concluídos`, 14, y + 2);
  return pdf;
}

/** Item já gravado na venda, igual para os dois tipos. */
export type SavedItem = { id: string; name: string; detail: string; quantity: number; priceCents: number; isDevice: boolean };
/** Desconto que acompanha os itens que ficaram: proporcional, arredondado para o centavo. */
export function keptDiscount(discountCents: number, originalCents: number, keptCents: number): number {
  if (discountCents <= 0 || originalCents <= 0) return 0;
  return Math.min(keptCents, Math.round((discountCents * Math.min(keptCents, originalCents)) / originalCents));
}
/** Positivo: cliente paga. Negativo: loja devolve. */
export const exchangeDifference = (newTotal: number, tradeIn: number, netReceived: number) => newTotal - tradeIn - netReceived;

export type TicketLine = { text: string; bold?: boolean; center?: boolean; rule?: boolean };
type TicketStore = { name: string; document?: string | null; phone?: string | null; address?: string | null };
const itemsOf = (d: ReceiptDoc) => d.items;
/** Cupom de 80 mm: recibo do cliente ou via de entrega (endereço, telefone, itens e valor a receber). */
export function ticketLines(kind: "recibo" | "delivery", d: ReceiptDoc, store: TicketStore, extra: { paymentText?: string; balanceCents: number | null; deliveryType?: string }): TicketLine[] {
  const total = itemsOf(d).reduce((a, i) => a + i.unitCents * i.quantity - i.discountCents, 0);
  const discount = itemsOf(d).reduce((a, i) => a + i.discountCents, 0);
  const l: Array<TicketLine | null | "" | undefined | false> = [
    { text: store.name, bold: true, center: true },
    store.document && { text: `CNPJ/CPF: ${store.document}`, center: true },
    store.phone && { text: store.phone, center: true },
    store.address && { text: store.address, center: true },
    { text: "", rule: true },
    { text: kind === "recibo" ? "RECIBO DE VENDA" : "ENTREGA", bold: true, center: true },
    { text: `Venda: ${d.number || "—"}` },
    { text: `Data: ${formatDate(d.date)}` },
    d.seller && { text: `Vendedor: ${d.seller}` },
    d.cancelled && { text: "VENDA CANCELADA", bold: true, center: true },
    { text: "", rule: true },
    { text: `Cliente: ${d.client.name || "Não identificado"}`, bold: kind === "delivery" },
    d.client.phone && { text: `Telefone: ${d.client.phone}` },
    kind === "recibo" && d.client.document && { text: `CPF/CNPJ: ${d.client.document}` },
    kind === "delivery" ? { text: `Endereço: ${d.client.address || "________________________________"}` } : d.client.address && { text: d.client.address },
    kind === "delivery" && extra.deliveryType && { text: `Entrega por: ${extra.deliveryType}` },
    { text: "", rule: true },
    ...itemsOf(d).flatMap((i): TicketLine[] => {
      const name = [i.name, i.storage, i.color].filter((x, n) => x && (n === 0 || !i.name.toLowerCase().includes(x.toLowerCase()))).join(" ");
      return [
        { text: `${i.quantity}x ${name}` },
        ...(i.imei && !i.name.includes(i.imei) ? [{ text: `IMEI: ${i.imei}` }] : []),
        ...(kind === "recibo" ? [{ text: `${formatCents(i.unitCents)} un. · ${formatCents(i.unitCents * i.quantity)}` }] : []),
      ];
    }),
    { text: "", rule: true },
  ];
  if (kind === "recibo") {
    if (discount > 0) l.push({ text: `Desconto: ${formatCents(discount)}` });
    l.push({ text: `TOTAL: ${formatCents(total)}`, bold: true });
    for (const p of d.payments) l.push({ text: `${p.method}${Number(p.installments) > 1 ? ` ${p.installments}x` : ""}: ${formatCents(p.amountCents)}` });
    if (d.tradeIn) l.push({ text: `Aparelho na troca (${d.tradeIn.model}): ${formatCents(d.tradeIn.valueCents)}` });
    if (!d.payments.length && extra.paymentText) l.push({ text: `Pagamento: ${extra.paymentText}` });
    if (extra.balanceCents) l.push({ text: `Saldo pendente: ${formatCents(extra.balanceCents)}`, bold: true });
    l.push({ text: "", rule: true }, { text: "Sem valor fiscal", center: true });
  } else {
    // Venda importada não traz saldo: a via não afirma que está pago.
    l.push({ text: extra.balanceCents == null ? "Valor a receber: ______________" : `Valor a receber: ${formatCents(extra.balanceCents)}`, bold: true }, { text: "" }, { text: "Recebido por: _____________________" }, { text: "Data/hora: ____/____  ____:____" });
  }
  return l.filter((x): x is TicketLine => !!x);
}

export async function ticketPdf(lines: TicketLine[], signature?: string | null) {
  const { jsPDF } = await import("jspdf");
  const measure = new jsPDF({ unit: "mm", format: [80, 200] });
  measure.setFontSize(9);
  const rows = lines.flatMap((l) => (l.rule ? [l] : (measure.splitTextToSize(l.text || " ", 70) as string[]).map((text) => ({ ...l, text }))));
  const height = Math.max(81, rows.length * 4.2 + 14 + (signature ? 28 : 0));
  const pdf = new jsPDF({ unit: "mm", format: [80, height] });
  pdf.setFontSize(9);
  let y = 7;
  for (const r of rows) {
    if (r.rule) pdf.line(5, y - 1.2, 75, y - 1.2);
    else {
      pdf.setFont("helvetica", r.bold ? "bold" : "normal");
      pdf.text(r.text, r.center ? 40 : 5, y, r.center ? { align: "center" } : {});
    }
    y += 4.2;
  }
  if (signature) {
    pdf.addImage(signature, "PNG", 15, y, 50, 18);
    pdf.text("Assinatura do cliente", 40, y + 22, { align: "center" });
  }
  return pdf;
}

export const FILE_MAX = 10 * 1024 * 1024;
export const FILE_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic", "application/xml", "text/xml"];
export const safeFileName = (name: string) =>
  name.normalize("NFD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+/, "").slice(-80) || "arquivo";
/** "1767110000000-foto.jpg" → "foto.jpg" */
export const shownFileName = (stored: string) => stored.replace(/^\d{13}-/, "");
export const SIGNATURE = "assinatura.png";
export const moneyCents = (v: number | string | null | undefined) => toCents(v ?? 0);
