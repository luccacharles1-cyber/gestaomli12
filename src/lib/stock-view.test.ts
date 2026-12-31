import { describe, expect, it } from "vitest";
import { clampPhoto, DEFAULT_VIEW, nextSort, parseStockView, sortStock, stockCode, stockTable, stockViewKey, type StockRow } from "./stock-view";

const d = (p: Partial<StockRow>) => ({ id: "1", model: "iPhone 15", storage: "128 GB", category: "iPhone", brand: "Apple", condition: "seminovo", status: "disponivel", created_at: "2026-12-30T12:00:00Z", acquired_at: "2026-12-20", internal_code: null, external_ref: "mp:123", imei1: "350", sale_price: null, cost: null, color: null, serial_number: null, battery_health: null, ...p }) as StockRow;

describe("visualização do estoque", () => {
  it("preferência salva é validada; inválida volta ao padrão", () => {
    expect(parseStockView(JSON.stringify({ photo: 160, hidden: ["cost", "xx"] }))).toEqual({ photo: 160, hidden: ["cost"] });
    for (const raw of [null, "{", "[]", '{"photo":"160"}']) expect(parseStockView(raw)).toEqual(DEFAULT_VIEW);
    expect([clampPhoto(10), clampPhoto(123.4), clampPhoto(9999)]).toEqual([48, 123, 320]);
    expect(stockViewKey("u1", "l1")).not.toBe(stockViewKey("u1", "l2"));
  });
  it("ordena com valor pendente sempre no fim", () => {
    const rows = [d({ id: "a" }), d({ id: "b", sale_price: 900 }), d({ id: "c", sale_price: 1500 })];
    const ids = (dir: 1 | -1) => sortStock(rows, { key: "price", dir }).map((x) => x.id).join("");
    expect([ids(1), ids(-1)]).toEqual(["bca", "cba"]);
    expect(sortStock(rows, null)).toBe(rows);
    expect(nextSort(nextSort(nextSort(null, "price"), "price"), "price")).toBeNull();
  });
  it("código e exportação sem custo para quem não pode ver", () => {
    expect([stockCode(d({})), stockCode(d({ internal_code: "A1" }))]).toEqual(["123", "A1"]);
    expect(stockTable([d({ cost: 10 })], false)[0]).not.toContain("Valor custo");
    expect(stockTable([d({ cost: 10 })], true)[1]).toContain(10);
  });
});
