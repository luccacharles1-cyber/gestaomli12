/** Regras puras das ações da lista de Vendas (valores em centavos). */
import { toCents, formatCents } from "./money";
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
};
export type SaleFilters = { code: string; client: string; seller: string; from: string; to: string; type: string; value: string; status: string; origin: string };
export const ALL = "todas";
export const EMPTY_FILTERS: SaleFilters = { code: "", client: "", seller: ALL, from: "", to: "", type: ALL, value: "", status: ALL, origin: ALL };

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
export function filterSales(rows: SaleListRow[], f: SaleFilters): SaleListRow[] {
  const value = f.value.replace(/[^\d,]/g, "");
  return rows.filter(
    (r) =>
      (!f.code.trim() || r.code.includes(f.code.trim())) &&
      (!f.client.trim() || norm(r.client).includes(norm(f.client))) &&
      (f.seller === ALL || norm(r.seller) === norm(f.seller)) &&
      (f.type === ALL || norm(r.type) === norm(f.type)) &&
      (!f.from || r.day >= f.from) &&
      (!f.to || r.day <= f.to) &&
      (!value || formatCents(r.totalCents).replace(/[^\d,]/g, "").startsWith(value)) &&
      (f.status === ALL || r.status === f.status) &&
      (f.origin === ALL || (f.origin === "gestao") === (r.kind === "gestao")),
  );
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
