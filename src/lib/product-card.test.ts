import { describe, expect, it } from "vitest";
import { fitContain, prettyColor, prettyModel, prettyStorage, productCardLines } from "./product-card";

describe("cartão do produto", () => {
  const d = {
    model: "IPHONE 15 PRO MAX",
    storage: "256 GB",
    color: "TITÂNIO NATURAL",
    condition: "seminovo",
    battery_health: 85,
    sale_price: 4300,
  };

  it("mostra modelo, capacidade e cor numa linha, condição e bateria na outra, e o preço em reais", () => {
    expect(productCardLines(d)).toEqual({
      title: "iPhone 15 Pro Max",
      specs: "256 GB · Titânio Natural",
      condition: "Seminovo · Bateria 85%",
      price: expect.stringMatching(/^R\$\s4\.300,00$/),
    });
  });

  it("cada aparelho leva o próprio preço; sem preço válido não há preço", () => {
    expect(productCardLines({ ...d, sale_price: "1.00" }).price).toMatch(/1,00$/);
    expect(productCardLines({ ...d, sale_price: 2600 }).price).toMatch(/2\.600,00$/);
    expect(productCardLines({ ...d, sale_price: null }).price).toBeNull();
    expect(productCardLines({ ...d, sale_price: 0 }).price).toBeNull();
  });

  it("omite o que não está cadastrado", () => {
    expect(productCardLines({ ...d, color: null, battery_health: null })).toMatchObject({ specs: "256 GB", condition: "Seminovo" });
    expect(productCardLines({ ...d, storage: null, color: null, condition: "novo", battery_health: null })).toMatchObject({ specs: "", condition: "Novo" });
  });

  it("escreve o modelo como a Apple", () => {
    expect(prettyModel("IPHONE 14 PLUS")).toBe("iPhone 14 Plus");
    expect(prettyModel("iPhone 16 pro Max 256g")).toBe("iPhone 16 Pro Max");
    expect(prettyModel("IPHONE 13 MINI 128 GB")).toBe("iPhone 13 mini");
    expect(prettyModel("IPAD AIR")).toBe("iPad Air");
  });

  it("normaliza capacidade e cor", () => {
    expect(prettyStorage("256GB")).toBe("256 GB");
    expect(prettyStorage("1 tb")).toBe("1 TB");
    expect(prettyColor("preto espacial")).toBe("Preto Espacial");
    expect(prettyColor("AZUL DE PACIFICO")).toBe("Azul de Pacifico");
  });

  it("encaixa a foto inteira na moldura, sem cortar", () => {
    const box = { x: 92, y: 168, w: 896, h: 622 };
    const land = fitContain(4032, 3024, box);
    expect(land.w).toBeLessThanOrEqual(896);
    expect(land.h).toBeLessThanOrEqual(622);
    expect(land.w / land.h).toBeCloseTo(4 / 3, 1);
    const port = fitContain(3024, 4032, box);
    expect(port).toMatchObject({ h: 622, y: 168 });
    expect(Math.abs(port.x + port.w / 2 - 540)).toBeLessThanOrEqual(1);
  });
});
