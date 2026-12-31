import { describe, expect, it } from "vitest";
import { marginPct, markupPct, parsePct, pctText, saleFromMarkup } from "./product-price";

describe("preço e margem", () => {
  it("dá os mesmos números do Mercado Phone", () => {
    expect(pctText(markupPct(370000, 460000))).toBe("24,32");
    expect(pctText(marginPct(370000, 460000))).toBe("19,57");
  });
  it("recalcula a venda pelo mark-up", () => {
    expect(saleFromMarkup(370000, 50)).toBe(555000);
    expect(saleFromMarkup(10000, -150)).toBe(0);
  });
  it("sem custo ou sem venda não inventa percentual", () => {
    expect(markupPct(0, 1000)).toBeNull();
    expect(marginPct(1000, 0)).toBeNull();
    expect(pctText(null)).toBe("");
  });
  it("lê o percentual digitado", () => {
    expect(parsePct("24,32")).toBe(24.32);
    expect(parsePct("-5 %")).toBe(-5);
    expect(parsePct("abc")).toBeNull();
  });
});
