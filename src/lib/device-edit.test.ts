import { describe, expect, it } from "vitest";
import { changedFields, parseTags } from "./device-edit";

describe("editar aparelho", () => {
  it("separa as tags", () => expect(parseTags("Vitrine, vitrine , ,Promo")).toEqual(["Vitrine", "Promo"]));
  it("envia só o que mudou, sem repetir o status já gravado", () => {
    const saved = { status: "disponivel", sale_price: 4600, test_checklist: { b: true, a: false }, tags: [] };
    expect(changedFields({ status: "disponivel", sale_price: 4700, test_checklist: { a: false, b: true }, tags: [], ram: null }, saved)).toEqual({ sale_price: 4700 });
  });
  it("permite limpar um campo preenchido", () => expect(changedFields({ color: null }, { color: "Azul" })).toEqual({ color: null }));
  it("cadastro novo leva só os campos preenchidos", () => expect(changedFields({ model: "iPhone 16", ram: null, tags: [], battery_health: 0 })).toEqual({ model: "iPhone 16", battery_health: 0 }));
});
