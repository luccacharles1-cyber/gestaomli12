import { describe, expect, it } from "vitest";
import { EMPTY_FILTERS, exchangeDifference, exportRows, filterSales, keptDiscount, safeFileName, shownFileName, ticketLines, ticketPdf, toCsv, type SaleListRow } from "./sale-actions";
import type { ReceiptDoc } from "./receipt-document";

const row = (p: Partial<SaleListRow>): SaleListRow => ({ kind: "mercado_phone", id: "1", code: "10488084", client: "JOÃO DA SILVA", seller: "HIENDOR", day: "2026-12-29", when: "29/12/2026", type: "Trafego Pago", totalCents: 930000, balanceCents: 0, status: "concluida", ...p });
const rows = [row({}), row({ id: "2", kind: "gestao", code: "25", client: "=Ana", type: "Google", day: "2026-12-10", totalCents: 5000, status: "cancelada" })];
const ids = (f: object) => filterSales(rows, { ...EMPTY_FILTERS, ...f }).map((r) => r.id);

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
