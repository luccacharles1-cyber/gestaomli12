import { describe, expect, it } from "vitest";
import { importedPayments, salesPdf, toXml, EMPTY_FILTERS, exchangeDifference, exportRows, filterSales, keptDiscount, safeFileName, shownFileName, ticketLines, ticketPdf, toCsv, type SaleListRow } from "./sale-actions";
import type { ReceiptDoc } from "./receipt-document";

const row = (p: Partial<SaleListRow>): SaleListRow => ({ kind: "mercado_phone", id: "1", code: "10488084", client: "JOÃO DA SILVA", seller: "HIENDOR", day: "2026-12-29", when: "29/12/2026", type: "Trafego Pago", totalCents: 930000, balanceCents: 0, status: "concluida", document: "", imeis: [], payments: [], model: "normal", note: "", replaced: false, ...p });
const rows = [row({}), row({ id: "2", kind: "gestao", code: "25", client: "=Ana", type: "Google", day: "2026-12-10", totalCents: 5000, status: "cancelada" })];
const ids = (f: object) => filterSales(rows, { ...EMPTY_FILTERS, status: "todas", ...f }).map((r) => r.id);

describe("lista de vendas", () => {
  it("filtra por cada coluna", () => {
    expect(ids({})).toEqual(["1", "2"]);
    expect(ids({ client: "joao" })).toEqual(["1"]);
    expect(ids({ code: "25" })).toEqual(["2"]);
    expect(ids({ seller: "Hiendor", type: "google" })).toEqual(["2"]);
    expect(ids({ from: "2026-12-29", to: "2026-12-29" })).toEqual(["1"]);
    expect(ids({ value: "9.300,00" })).toEqual(["1"]);
    expect(ids({ status: "cancelada" })).toEqual(["2"]);
    expect(ids({ origin: "gestao" })).toEqual(["2"]);
  });
  it("busca única por cliente, código, CPF ou IMEI", () => {
    const one = [row({ document: "12345678901", imeis: ["356789012345678"], payments: ["Pix"], model: "upgrade", note: "Entregar à tarde" })];
    const n = (f: object) => filterSales(one, { ...EMPTY_FILTERS, ...f }).length;
    for (const search of ["joão da", "10488", "123.456.789-01", "3567890"]) expect(n({ search })).toBe(1);
    expect(n({ search: "maria 3567890" })).toBe(0);
    expect([n({ document: "123.456" }), n({ document: "x" }), n({ imei: "5678" }), n({ payment: "Pix" }), n({ payment: "Dinheiro" })]).toEqual([1, 0, 1, 1, 0]);
    expect([n({ model: "upgrade" }), n({ model: "normal" }), n({ note: "a tarde" }), n({ value: "9300" }), n({ value: "9.300" }), n({ value: "930" })]).toEqual([1, 0, 1, 1, 1, 0]);
  });
  it("cópia cancelada só aparece em Canceladas", () => {
    const copy = [row({ kind: "gestao", status: "cancelada", replaced: true })];
    expect(filterSales(copy, { ...EMPTY_FILTERS, status: "todas" })).toHaveLength(0);
    expect(filterSales(copy, { ...EMPTY_FILTERS, status: "cancelada" })).toHaveLength(1);
  });
  it("lê forma de pagamento e modelo do texto do Mercado Phone", () => {
    expect(importedPayments("PIX R$ 1.500,00; APARELHO iPhone 11 R$ 900,00")).toEqual({ payments: ["Pix"], model: "upgrade" });
    expect(importedPayments(null)).toEqual({ payments: [], model: "normal" });
  });
  it("exporta XML escapado e PDF", async () => {
    expect(toXml([row({ client: "A & <B>" })])).toContain("<cliente>A &amp; &lt;B&gt;</cliente>");
    const pdf = await salesPdf(Array.from({ length: 70 }, () => row({})), "Vendas");
    expect(pdf.getNumberOfPages()).toBe(3);
  });
  it("exporta sem virar fórmula na planilha", () => {
    expect(exportRows(rows)[1]![1]).toBe("'=Ana");
    expect(toCsv(rows)).toContain('"9300,00"');
  });
});

describe("troca e devolução", () => {
  it("desconto acompanha só o que ficou", () => {
    expect(keptDiscount(1000, 10000, 5000)).toBe(500);
    expect(keptDiscount(1000, 10000, 0)).toBe(0);
    expect(keptDiscount(1000, 10000, 20000)).toBe(1000);
  });
  it("diferença: positivo cliente paga, negativo loja devolve", () => {
    expect(exchangeDifference(120000, 0, 100000)).toBe(20000);
    expect(exchangeDifference(80000, 10000, 90000)).toBe(-20000);
  });
});

const doc: ReceiptDoc = {
  number: "MP00010488084", date: "2026-12-29", seller: "HIENDOR", cancelled: false,
  client: { name: "João", phone: "(31) 99999-0000", document: "", email: "", address: "Rua A, 10", cep: "", city: "", state: "" },
  items: [{ code: "", type: "Celular", name: "IPHONE 18", imei: "353234284394333", condition: "", storage: "256 GB", color: "", serial: "", battery: "", cycles: "", brand: "", quantity: 1, unitCents: 930000, discountCents: 10000, isPhone: true }],
  payments: [], tradeIn: null, notes: "",
};
describe("cupom 80 mm e entrega", () => {
  it("recibo mostra total, desconto e pagamento informado", () => {
    const t = ticketLines("recibo", doc, { name: "Loja" }, { paymentText: "PIX", balanceCents: null }).map((l) => l.text).join("\n");
    expect(t).toMatch(/TOTAL: R\$\s9\.200,00/);
    expect(t).toContain("Pagamento: PIX");
    expect(t).toContain("IMEI: 353234284394333");
  });
  it("entrega mostra endereço e só afirma o valor a receber quando conhecido", () => {
    const t = (b: number | null) => ticketLines("delivery", doc, { name: "Loja" }, { balanceCents: b }).map((l) => l.text).join("\n");
    expect(t(null)).toContain("Valor a receber: ____");
    expect(t(5000)).toMatch(/Valor a receber: R\$\s50,00/);
    expect(t(0)).toContain("Rua A, 10");
    expect(t(0)).not.toContain("un. ·");
  });
  it("gera um PDF de 80 mm", async () => {
    const pdf = await ticketPdf(ticketLines("recibo", doc, { name: "Loja" }, { balanceCents: 0 }));
    expect(Math.round(pdf.internal.pageSize.getWidth())).toBe(80);
  });
  it("nome de arquivo seguro", () => {
    expect(safeFileName("../Recibo João (1).pdf")).toBe("Recibo-Joao-1-.pdf");
    expect(shownFileName("1767110000000-foto.jpg")).toBe("foto.jpg");
  });
});
