import { describe, expect, it } from "vitest";
import { defaultTerm, receiptTotals } from "./receipt-document";
import {
  formatCpfCnpj,
  formatPhone,
  fromHistorical,
  fromSale,
  type HistoricalSale,
} from "./receipt-source";

const item = {
  position: 1,
  kind: "aparelho",
  description: "IPHONE 13",
  imei: "356938035643809",
  condition: "SEMINOVO",
  battery_health: 79,
  product_type: null,
  quantity: 1,
  unit_price: 1900,
};
const sale: HistoricalSale = {
  id: "h1",
  source_sale_id: "10429607",
  sold_on: "2026-12-24",
  seller_name: "V",
  client_name: "TESTE",
  client_id: null,
  discount: 0,
  payment_method: null,
  historical_sale_items: [
    {
      ...item,
      position: 2,
      kind: "produto",
      description: "CAPA IPHONE 13",
      imei: null,
      unit_price: 0,
    },
    item,
  ],
};
const device = {
  imei1: "356938035643809",
  storage: "256GB",
  color: "MEIA NOITE",
  serial_number: "S1",
  internal_code: null,
  battery_health: 80,
  brand: "APPLE",
  condition: "seminovo",
};

describe("dados do recibo", () => {
  it("venda importada usa o número do Mercado Phone e completa pelo estoque", () => {
    const d = fromHistorical(sale, null, [device]);
    expect(d.number).toBe("MP00010429607");
    expect(d.items.map((i) => [i.name, i.isPhone])).toEqual([
      ["IPHONE 13", true],
      ["CAPA IPHONE 13", false],
    ]);
    expect(d.items[0]).toMatchObject({ storage: "256GB", color: "MEIA NOITE", battery: "79" });
    expect(defaultTerm(d)).toBe("seminovo");
  });
  it("videogame fica sem termo", () =>
    expect(
      defaultTerm(
        fromHistorical(
          {
            ...sale,
            historical_sale_items: [
              { ...item, description: "PLAYSTATION 5 SONY", imei: null, condition: "NOVO" },
            ],
          },
          null,
          [],
        ),
      ),
    ).toBeNull());
  it("desconto entra uma vez no total", () =>
    expect(receiptTotals(fromHistorical({ ...sale, discount: 100 }, null, []))).toMatchObject({
      discount: 10000,
      total: 180000,
    }));
  it("venda do Gestão MLI traz troca e pagamentos", () => {
    const d = fromSale(
      {
        number: 23,
        date: "2026-11-11T15:00:00Z",
        status: "concluida",
        original: { total: 4000, received: 2500, balance: 0, discount: 0, subtotal: 4000 },
        snapshot: {
          items: [
            {
              model: "iPhone 15",
              imei1: "356938035643809",
              price: 4000,
              condition: "novo",
            } as never,
          ],
          trade_in: { model: "iPhone 11", agreed_value: 1500 },
          payments: [{ method: "cartao_credito", amount: 2500, installments: 10 }],
        },
      },
      [device],
    );
    expect(d.payments[0]).toMatchObject({ method: "CARTAO DE CREDITO", installments: "10" });
    expect(receiptTotals(d)).toMatchObject({ total: 400000, paid: 400000 });
    expect(defaultTerm(d)).toBe("lacrado_entrada");
  });
  it("formata CPF e telefone", () => {
    expect(formatCpfCnpj("00000000191")).toBe("000.000.001-91");
    expect(formatPhone("5531900000000")).toBe("(31) 90000-0000");
  });
});
