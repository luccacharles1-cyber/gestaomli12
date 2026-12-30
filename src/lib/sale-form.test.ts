import { describe, expect, it } from "vitest";
import { distributeDiscount, internalNote, percentOf, saleTypeOptions, usedOptions } from "./sale-form";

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
