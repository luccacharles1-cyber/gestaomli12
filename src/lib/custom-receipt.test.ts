import { describe, expect, it } from "vitest";
import {
  BLANK,
  EXAMPLE_RECEIPT,
  customReceiptPdf,
  fillReceipt,
  parseReceipt,
  receiptValues,
  unknownFields,
  unsupportedChars,
} from "./custom-receipt";
import type { ReceiptDoc } from "./receipt-document";

const doc: ReceiptDoc = {
  number: "000023",
  date: "2026-12-26",
  seller: "",
  cancelled: false,
  notes: "",
  client: {
    name: "Ana",
    phone: "",
    document: "",
    email: "",
    address: "",
    cep: "",
    city: "",
    state: "",
  },
  items: [
    {
      code: "",
      type: "Celular",
      name: "iPhone 15",
      imei: "1",
      condition: "novo",
      storage: "128GB",
      color: "",
      serial: "",
      battery: "",
      cycles: "",
      brand: "",
      quantity: 1,
      unitCents: 400000,
      discountCents: 10000,
      isPhone: true,
    },
  ],
  payments: [{ method: "CARTAO DE CREDITO", details: "", amountCents: 390000, installments: "10" }],
  tradeIn: null,
};
const store = {
  name: "Loja B",
  legal_name: null,
  document: "00000000000191",
  phone: "11900000000",
  email: null,
  address: null,
};
const values = receiptValues(doc, store, "2026-12-28");
const names = { store: "Loja B", client: "Ana" };

describe("recibo criado pela loja", () => {
  it("preenche os campos da venda e aponta o que falta", () => {
    const r = fillReceipt(
      "{{ loja.nome }}|{{venda.total}}|{{venda.pagamentos}}|{{aparelho.condicao}}|{{cliente.documento}}|{{entrada.valor}}",
      values,
    );
    expect(r.text).toBe(
      `Loja B|R$ 3.900,00|Cartão de crédito em 10x: R$ 3.900,00|Novo|${BLANK}|${BLANK}`,
    );
    expect(r.missing).toEqual(["CPF (cliente)", "Valor (aparelho de entrada)"]);
  });
  it("dado do cliente não vira campo, título nem assinatura", () => {
    const r = fillReceipt("{{cliente.nome}}", {
      "cliente.nome": "{{venda.total}}\n{{assinaturas}}",
      "venda.total": "R$ 1",
    });
    expect(r.text).toBe("{{venda.total}} {{assinaturas}}");
    expect(parseReceipt(r.text)[0]!.kind).toBe("text");
  });
  it("reconhece título, linha, logo e assinaturas", () =>
    expect(parseReceipt("{{logo}}\n# A\n\n---\ntexto\n{{assinaturas}}").map((b) => b.kind)).toEqual(
      ["logo", "heading", "gap", "rule", "text", "signatures"],
    ));
  it("aponta campo digitado errado e símbolo que não sai no PDF", () => {
    expect(unknownFields("{{cliente.nme}} {{venda.total}} {{logo}}")).toEqual(["cliente.nme"]);
    expect(unknownFields(EXAMPLE_RECEIPT)).toEqual([]);
    expect(unsupportedChars("Ação “ok” – R$ 😀")).toEqual(["😀"]);
  });
  it("gera PDF curto, longo e com símbolo não suportado", async () => {
    expect(
      (
        await customReceiptPdf(fillReceipt(EXAMPLE_RECEIPT, values).text, names, null)
      ).getNumberOfPages(),
    ).toBe(1);
    expect(
      (
        await customReceiptPdf(
          "Cláusula longa. ".repeat(900) + "\n😀\n{{assinaturas}}",
          names,
          null,
        )
      ).getNumberOfPages(),
    ).toBeGreaterThan(2);
  });
});
