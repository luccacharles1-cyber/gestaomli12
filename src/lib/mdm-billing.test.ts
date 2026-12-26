import { describe, expect, it } from "vitest";
import { DEFAULT_TEMPLATE, fillTemplate, suggestBlock, whatsappUrl } from "./mdm-billing";

const i = { client_name: "Maria da Silva", number: 3, open: "150.50", due_date: "2026-12-20" };
describe("mensagem de cobrança", () => {
  it("preenche as variáveis e tira a linha do link quando não há Pix", () => {
    const t = fillTemplate(DEFAULT_TEMPLATE, i, "Loja $& X", "https://a.b/i/1");
    expect(t).toContain("Olá Maria, tudo bem? Aqui é da Loja $& X. Sua parcela 3ª");
    expect(t).toContain("20/12/2026");
    expect(t).toContain("https://a.b/i/1");
    expect(fillTemplate(DEFAULT_TEMPLATE, i, "L", null)).not.toContain("link");
    expect(fillTemplate("{outro} {nome}", i, "L", null)).toBe("{outro} Maria");
  });
  it("monta o WhatsApp só com telefone válido", () => {
    expect(whatsappUrl("(31) 98888-7777", "oi & tchau")).toBe("https://wa.me/5531988887777?text=oi%20%26%20tchau");
    expect(whatsappUrl("5531988887777", "x")).toContain("/5531988887777?");
    expect([whatsappUrl(null, "x"), whatsappUrl("123", "x")]).toEqual([null, null]);
  });
  it("sugere bloqueio a partir do prazo", () => expect([suggestBlock(1, 2), suggestBlock(2, 2)]).toEqual([false, true]));
});
