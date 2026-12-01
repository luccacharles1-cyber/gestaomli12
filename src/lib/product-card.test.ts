import { describe, expect, it } from "vitest";
import { productCardLines } from "./product-card";

describe("cartão do produto", () => {
  it("mostra modelo, detalhes e preço, sem preço quando está pendente ou zerado", () => {
    const d = {
      model: "IPHONE 14",
      storage: "128 GB",
      color: "Meia Noite",
      condition: "seminovo",
      battery_health: 80,
      sale_price: 2600,
    };
    expect(productCardLines(d)).toEqual({
      title: "IPHONE 14 128 GB",
      details: "Meia Noite · Seminovo · Bateria 80%",
      price: expect.stringContaining("2.600,00"),
    });
    expect(productCardLines({ ...d, sale_price: null }).price).toBeNull();
    expect(productCardLines({ ...d, sale_price: 0 }).price).toBeNull();
  });
});
