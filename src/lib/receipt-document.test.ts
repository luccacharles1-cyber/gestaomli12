import { describe, expect, it } from "vitest";
import {
  defaultTerm,
  itemText,
  purchaseTermPdf,
  receiptMoney,
  receiptTotals,
  receiptWarnings,
  saleReceiptPdf,
  tradeInText,
  type ReceiptDoc,
  type ReceiptItem,
} from "./receipt-document";

const phone: ReceiptItem = {
  code: "13286430",
  type: "Celular",
  name: "IPHONE 17 PRO MAX",
  imei: "356938035643809",
  condition: "SEMINOVO",
  storage: "256GB",
  color: "LARANJA",
  serial: "SERIETESTE",
  battery: "100",
  cycles: "160",
  brand: "APPLE",
  quantity: 1,
  unitCents: 720000,
  discountCents: 0,
  isPhone: true,
};
const cable: ReceiptItem = {
  ...phone,
  code: "10621863",
  type: "Acessorios",
  name: "CAPA SPACE TRANSPARENTE",
  imei: "",
  condition: "",
  storage: "",
  color: "",
  serial: "",
  battery: "",
  cycles: "",
  brand: "",
  unitCents: 0,
  isPhone: false,
};
export const doc: ReceiptDoc = {
  number: "MP00010437335",
  date: "2026-12-26",
  seller: "VENDEDOR TESTE",
  cancelled: false,
  notes: "",
  client: {
    name: "CLIENTE DE TESTE",
    phone: "(31) 90000-0000",
    document: "000.000.000-00",
    email: "",
    address: "Rua Exemplo, 65, Centro",
    cep: "33000-000",
    city: "Santa Luzia",
    state: "MG",
  },
  items: [phone, cable],
  payments: [
    { method: "PIX", details: "", amountCents: 160000, installments: "" },
    { method: "CARTAO DE CREDITO", details: "", amountCents: 100000, installments: "1" },
  ],
  tradeIn: {
    code: "13287638",
    model: "IPHONE 16 PRO MAX",
    storage: "256GB",
    color: "TITÂNIO PRETO",
    battery: "86",
    imei1: "490154203237518",
    imei2: "",
    serial: "SERIE2",
    condition: "SEMINOVO",
    valueCents: 460000,
  },
};
describe("recibo da venda", () => {
  it("descreve itens como o Mercado Phone", () => {
    expect(itemText(phone)).toBe(
      "Celular - IPHONE 17 PRO MAX - IMEI: 356938035643809 - SEMINOVO - 256GB - LARANJA - SERIETESTE - Id: 13286430 - Saúde bateria: 100 - Ciclo bateria: 160 - APPLE",
    );
    expect(itemText(cable)).toBe("Acessorios - CAPA SPACE TRANSPARENTE - Id: 10621863");
    expect(tradeInText(doc.tradeIn!)).toBe(
      "IPHONE 16 PRO MAX - 256GB - TITÂNIO PRETO - Bateria: 86 - IMEI: 490154203237518",
    );
    expect(receiptMoney(0)).toBe("R$");
    expect(receiptMoney(720000)).toBe("R$ 7.200,00");
  });
  it("soma o aparelho de entrada nos pagamentos", () =>
    expect(receiptTotals(doc)).toEqual({
      quantity: 2,
      unit: 720000,
      discount: 0,
      total: 720000,
      paid: 720000,
    }));
  it("escolhe o termo pela venda", () => {
    expect(defaultTerm(doc)).toBe("seminovo_entrada");
    expect(defaultTerm({ ...doc, tradeIn: null })).toBe("seminovo");
    expect(defaultTerm({ ...doc, items: [cable] })).toBeNull();
  });
  it("avisa sobre falta de dados e diferença de valor", () => {
    expect(receiptWarnings(doc)).toEqual([]);
    expect(receiptWarnings({ ...doc, number: "" })).toEqual(["Falta o número do recibo."]);
    expect(receiptWarnings({ ...doc, payments: [], tradeIn: null })[0]).toContain(
      "o termo de garantia muda",
    );
    expect(receiptWarnings({ ...doc, payments: [] })[0]).toMatch(/somam R\$\s4\.600,00/);
    expect(receiptWarnings({ ...doc, client: { ...doc.client, document: "" } })).toEqual([
      "Falta o CPF do cliente.",
    ]);
  });
  it("gera os dois PDFs; sem entrada não há termo de compra", async () => {
    expect((await saleReceiptPdf(doc, "seminovo_entrada", null)).getNumberOfPages()).toBe(3);
    expect(
      (
        await saleReceiptPdf({ ...doc, items: [cable], tradeIn: null }, null, null)
      ).getNumberOfPages(),
    ).toBe(1);
    expect((await purchaseTermPdf(doc, null, "2026-12-28")).getNumberOfPages()).toBe(1);
    await expect(purchaseTermPdf({ ...doc, tradeIn: null }, null)).rejects.toThrow(
      "não tem aparelho de entrada",
    );
  });
});
