import { describe, expect, it } from "vitest";
import {
  blankItem,
  blankReceipt,
  defaultTerm,
  itemOfKind,
  receiptWarnings,
  saleReceiptPdf,
  type ReceiptDoc,
} from "./receipt-document";
import { fromHistorical, type HistoricalSale } from "./receipt-source";

const sale: HistoricalSale = {
  id: "h1",
  source_sale_id: "10437335",
  sold_on: "2026-12-26",
  seller_name: "VENDEDOR TESTE",
  client_name: "CLIENTE DE TESTE",
  client_id: "c1",
  discount: 50,
  payment_method: null,
  historical_sale_items: [
    {
      position: 1,
      kind: "aparelho",
      description: "IPHONE 15",
      imei: "356938035643809",
      condition: "SEMINOVO",
      battery_health: 90,
      product_type: null,
      quantity: 1,
      unit_price: 3500,
    },
    {
      position: 2,
      kind: "acessorio",
      description: "CAPA TRANSPARENTE",
      imei: null,
      condition: null,
      battery_health: null,
      product_type: "Acessorios",
      quantity: 2,
      unit_price: 40,
    },
  ],
};
const client = {
  name: "CLIENTE DE TESTE",
  document: "00000000000",
  whatsapp: "5531900000000",
  email: "cliente@exemplo.com",
  address: "Rua Exemplo, 65, Centro",
};
const device = {
  imei1: "356938035643809",
  storage: "128GB",
  color: "PRETO",
  serial_number: "SERIETESTE",
  internal_code: "13286430",
  battery_health: 90,
  brand: "APPLE",
  condition: "SEMINOVO",
};

/** O que a pessoa digita no "Criar recibo" para repetir a venda acima. */
function typedByHand(): ReceiptDoc {
  const d = blankReceipt("2026-12-26");
  return {
    ...d,
    number: "MP00010437335",
    seller: "VENDEDOR TESTE",
    client: {
      ...d.client,
      name: "CLIENTE DE TESTE",
      phone: "(31) 90000-0000",
      document: "000.000.000-00",
      email: "cliente@exemplo.com",
      address: "Rua Exemplo, 65, Centro",
    },
    items: [
      {
        ...blankItem("aparelho"),
        name: "IPHONE 15",
        imei: "356938035643809",
        condition: "SEMINOVO",
        storage: "128GB",
        color: "PRETO",
        serial: "SERIETESTE",
        battery: "90",
        code: "13286430",
        brand: "APPLE",
        unitCents: 350000,
        discountCents: 5000,
      },
      { ...blankItem("acessorio"), name: "CAPA TRANSPARENTE", quantity: 2, unitCents: 4000 },
    ],
  };
}
// jsPDF grava a hora da geração e um id aleatório; o resto do arquivo tem de ser idêntico.
const bytes = async (d: ReceiptDoc) =>
  (await saleReceiptPdf(d, defaultTerm(d), null))
    .output()
    .replace(/\/CreationDate \(.*?\)/g, "")
    .replace(/\/ID \[.*?\]/g, "");

describe("recibo criado do zero", () => {
  it("começa em branco com a data informada", () => {
    const d = blankReceipt("2026-12-28");
    expect(d.date).toBe("2026-12-28");
    expect(d.items).toEqual([]);
    expect(d.client.name).toBe("");
    expect(receiptWarnings(d)).toContain("Adicione pelo menos um produto.");
  });
  it("mesmos dados geram o mesmo PDF da venda importada", async () => {
    const fromSale = fromHistorical(sale, client, [device]);
    const byHand = typedByHand();
    expect(byHand).toEqual(fromSale);
    expect(await bytes(byHand)).toBe(await bytes(fromSale));
    // A comparação enxerga o conteúdo: um dado diferente muda o PDF.
    expect(await bytes({ ...byHand, number: "MP00010437336" })).not.toBe(await bytes(fromSale));
  });
  it("trocar para acessório limpa os dados de celular e tira o termo", () => {
    const phone = typedByHand().items[0]!;
    const acc = itemOfKind(phone, "acessorio");
    expect(acc).toMatchObject({ type: "Acessorios", isPhone: false, imei: "", brand: "" });
    expect(acc.name).toBe("IPHONE 15");
    expect(defaultTerm({ ...typedByHand(), items: [acc] })).toBeNull();
  });
  it("o termo segue a mesma regra automática", () => {
    const d = typedByHand();
    const novo = { ...d, items: [{ ...d.items[0]!, condition: "NOVO" }] };
    const entrada = {
      ...d,
      tradeIn: {
        code: "",
        model: "IPHONE 12",
        storage: "",
        color: "",
        battery: "",
        imei1: "1",
        imei2: "",
        serial: "",
        condition: "SEMINOVO",
        valueCents: 1,
      },
    };
    expect(defaultTerm(d)).toBe("seminovo");
    expect(defaultTerm(entrada)).toBe("seminovo_entrada");
    expect(defaultTerm(novo)).toBe("lacrado");
    expect(defaultTerm({ ...novo, tradeIn: entrada.tradeIn })).toBe("lacrado_entrada");
  });
  it("avisa sobre produto incompleto", () => {
    const d = typedByHand();
    const bad = {
      ...d,
      date: "",
      items: [{ ...blankItem("acessorio"), quantity: 0, discountCents: 100 }],
    };
    expect(receiptWarnings(bad)).toEqual(
      expect.arrayContaining([
        "Falta a data do recibo.",
        "Há produto sem nome.",
        "Há produto com quantidade inválida.",
        "Há produto com desconto maior que o valor.",
      ]),
    );
  });
});
