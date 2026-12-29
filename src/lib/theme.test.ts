import { describe, expect, it } from "vitest";
import { parseTheme, THEME_BOOT_SCRIPT, THEME_KEY } from "./theme";

describe("tema", () => {
  it("o escuro é o padrão; só 'light' escolhido liga o claro", () => {
    expect(parseTheme("dark")).toBe("dark");
    expect(parseTheme("light")).toBe("light");
    expect(parseTheme(null)).toBe("dark");
    expect(parseTheme("roxo")).toBe("dark");
  });
  it("o script do <head> lê a mesma chave salva", () => {
    expect(THEME_BOOT_SCRIPT).toContain(JSON.stringify(THEME_KEY));
    expect(() => new Function(THEME_BOOT_SCRIPT)).not.toThrow();
  });
});
