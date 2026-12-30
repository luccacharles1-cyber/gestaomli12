import { describe, expect, it } from "vitest";
import { distributeDiscount, internalNote, percentOf, saleTypeOptions, usedOptions, parsePayments, paymentsText } from "./sale-form";

describe("formulário de nova venda", () => {
  it("reparte o desconto sem perder centavos e sem passar do valor da linha", () => {
    expect(distributeDiscount([10000, 10000, 10000], 1000).reduce((a, b) => a + b, 0)).toBe(1000);
    expect(distributeDiscount([730000, 10000], 74000)).toEqual([73000, 1000]);
    expect(distributeDiscount([100, 1], 500)).toEqual([100, 1]);
    expect(distributeDiscount([333, 0, 334], 100)).toEqual([50, 0, 50]);
    expect(distributeDiscount([0, 0], 500)).toEqual([0, 0]);
    expect(distributeDiscount([], 500)).toEqual([]);
  });
  it("calcula percentual e recusa valor inválido", () => {
    expect(percentOf("10", 740000)).toBe(74000);
    expect(percentOf("7,5%", 10000)).toBe(750);
    expect(percentOf("101", 10000)).toBeNull();
    expect(percentOf("abc", 10000)).toBeNull();
  });
  it("lista as opções da loja sem repetir e usa o padrão quando não há histórico", () => {
    expect(usedOptions(["Trafego Pago", " trafego  pago", null, "google"], ["x"])).toEqual(["google", "Trafego Pago"]);
    expect(saleTypeOptions([])).toContain("Google");
  });
  it("junta os detalhes dos pagamentos na observação interna", () => {
    expect(internalNote(" ligar amanhã ", [{ label: "Pix", details: "conta Inter" }, { label: "Dinheiro", details: " " }])).toBe("ligar amanhã\nPagamento Pix: conta Inter");
    expect(internalNote("", [])).toBe("");
  });
});

describe("pagamentos em texto das vendas importadas", () => {
  const short = (t: string) => parsePayments(t).map((p) => [p.method, p.amountCents, p.installments, p.details]);
  it("lê os formatos que já existem no histórico", () => {
    expect(parsePayments("")).toEqual([]);
    expect(short("PIX, CARTAO DE CREDITO e APARELHO")).toEqual([["PIX", null, "", ""], ["CARTAO DE CREDITO", null, "", ""], ["APARELHO", null, "", ""]]);
    expect(short("PIX R$ 1.500,00 + Aparelho R$ 3.300,00 (venda com upgrade)")).toEqual([["PIX", 150000, "", ""], ["APARELHO", 330000, "", ""]]);
    expect(short("Cartão de crédito R$ 1.950,00 (10x); Pix R$ 35,00; APARELHO IPHONE 11 R$ 150,00")).toEqual([["CARTAO DE CREDITO", 195000, "10", ""], ["PIX", 3500, "", ""], ["APARELHO", 15000, "", "IPHONE 11"]]);
  });
  it("parcela sem parênteses", () => expect(short("Cartão de crédito 12x R$ 10.600,00")).toEqual([["CARTAO DE CREDITO", 1060000, "12", ""]]));
  it("grava e lê de volta sem perder nada", () => {
    const list = [{ method: "PIX", amountCents: 100000, installments: "", details: "conta de João e Maria" }, { method: "CARTAO DE CREDITO", amountCents: 830000, installments: "12", details: "" }];
    expect(parsePayments(paymentsText(list))).toEqual(list);
    expect(parsePayments(paymentsText(list.slice(0, 1)))).toEqual(list.slice(0, 1));
  });
});
