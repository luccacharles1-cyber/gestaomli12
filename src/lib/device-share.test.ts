import { describe, expect, it } from "vitest";
import { deviceShareText } from "./device-share";

const device = { model: "iPhone 15", storage: "128GB", color: "Preto", condition: "seminovo" as const, battery_health: 87, sale_price: 4000, notes: "Segredo interno", origin_name: "Fornecedor privado", purchase_cost: 1200, margin: 2800 };
const NBSP = " ";

describe("commercial device sharing", () => {
  it("seminovo com bateria e preço: descrição, valor em negrito e pergunta sobre fotos", () => {
    expect(deviceShareText(device, true, true).text).toBe(
      `iPhone 15 128GB Preto, seminovo, com saúde da bateria em 87%.\n\nValor: *R$${NBSP}4.000,00*\n\nQuer que eu mande mais fotos dele?`,
    );
  });
  it("novo sem preço cadastrado: pergunta pelo valor e omite o preço", () => {
    const r = deviceShareText({ ...device, model: "iPhone 16 Pro", storage: "256GB", color: "Titânio Natural", condition: "novo", battery_health: null, sale_price: null }, true, true);
    expect(r.text).toBe("iPhone 16 Pro 256GB Titânio Natural, novo.\n\nQuer saber o valor e as formas de pagamento?");
    expect(r.omitted).toEqual(["Preço de venda não cadastrado; será omitido."]);
  });
  it("sem bateria cadastrada a primeira linha termina na condição", () => {
    expect(deviceShareText({ ...device, battery_health: null }, true, true).text.split("\n")[0]).toBe("iPhone 15 128GB Preto, seminovo.");
  });
  it("sem armazenamento ou cor usa só o que está cadastrado", () => {
    expect(deviceShareText({ ...device, storage: null, color: " " }, true, false).text.split("\n")[0]).toBe("iPhone 15, seminovo, com saúde da bateria em 87%.");
  });
  it("preço desmarcado: descrição e pergunta pelo valor", () => {
    expect(deviceShareText(device, true, false).text).toBe(
      "iPhone 15 128GB Preto, seminovo, com saúde da bateria em 87%.\n\nQuer saber o valor e as formas de pagamento?",
    );
  });
  it("só o preço: valor e pergunta sobre fotos", () => {
    expect(deviceShareText(device, false, true).text).toBe(`Valor: *R$${NBSP}4.000,00*\n\nQuer que eu mande mais fotos dele?`);
  });
  it("nada marcado não gera texto", () => {
    expect(deviceShareText(device, false, false).text).toBe("");
  });
  it("omite o que falta em vez de inventar", () => {
    expect(deviceShareText({ ...device, model: " ", sale_price: null }, true, true)).toEqual({ text: "", omitted: ["Descrição comercial não cadastrada; será omitida.", "Preço de venda não cadastrado; será omitido."] });
  });
  it("mantém preço zero cadastrado", () => {
    expect(deviceShareText({ ...device, sale_price: 0 }, false, true).text).toBe(`Valor: *R$${NBSP}0,00*\n\nQuer que eu mande mais fotos dele?`);
  });
  it("nunca inclui campos internos", () => {
    const text = deviceShareText(device, true, true).text;
    for (const s of ["Segredo", "Fornecedor", "1.200", "2.800"]) expect(text).not.toContain(s);
  });
  it("no máximo um negrito e nenhum travessão", () => {
    const text = deviceShareText(device, true, true).text;
    expect(text.match(/\*/g)?.length ?? 0).toBeLessThanOrEqual(2);
    expect(text).not.toMatch(/[—–]/);
  });
});
