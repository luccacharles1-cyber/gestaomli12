import { describe, expect, it } from "vitest";
import { groupByArea, NO_AREA, stockArea } from "./stock-area";

describe("área do estoque", () => {
  it("lê o tipo do Mercado Phone sem depender de acento, caixa ou plural", () => {
    for (const c of ["Acessorios", "acessório", "ACESSÓRIOS"]) expect(stockArea(c)).toBe("Acessórios");
    for (const c of ["CARREGADOR", "Carregadores"]) expect(stockArea(c)).toBe("Carregadores");
    expect(stockArea("FONE")).toBe("Fones");
    expect(stockArea(" Games ")).toBe("Games");
    expect(stockArea(null)).toBe(NO_AREA);
    expect(stockArea("  ")).toBe(NO_AREA);
  });

  it("agrupa na ordem das áreas e soma as unidades", () => {
    const groups = groupByArea([
      { category: null, quantity: 0 },
      { category: "FONE", quantity: 2 },
      { category: "Games", quantity: 1 },
      { category: "Acessorios", quantity: 5 },
      { category: "CARREGADOR", quantity: 9 },
      { category: "acessórios", quantity: 3 },
    ]);
    expect(groups.map((g) => [g.area, g.items.length, g.units])).toEqual([
      ["Acessórios", 2, 8], ["Carregadores", 1, 9], ["Fones", 1, 2], ["Games", 1, 1], [NO_AREA, 1, 0],
    ]);
  });
});
