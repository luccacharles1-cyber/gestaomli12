import { describe, expect, it } from "vitest";
import { storeHeaderLogo } from "./store-header-logo";

describe("storeHeaderLogo", () => {
  it("mostra a logo na conta support@ com a loja DELUCCA", () => {
    expect(storeHeaderLogo("support@deluccaprime.com", "58.942.726/0001-23")).toBe("/delucca-logo.png");
  });
  it("mantém o nome para outra conta da mesma loja", () => {
    expect(storeHeaderLogo("vendedor@deluccaprime.com", "58942726000123")).toBeNull();
    expect(storeHeaderLogo(null, "58942726000123")).toBeNull();
  });
  it("mantém o nome quando a conta abre outra loja", () => {
    expect(storeHeaderLogo("support@deluccaprime.com", "11222333000181")).toBeNull();
    expect(storeHeaderLogo("support@deluccaprime.com", null)).toBeNull();
  });
});
