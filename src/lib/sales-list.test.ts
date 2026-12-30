import { describe, expect, it } from "vitest";
import { isReplacedMercadoPhoneCopy, showGestaoSale } from "./sales-list";

const remoteBySale = new Map([
  ["copia", "10473399"],
  ["sem-historico", "10469480"],
]);
const history = new Set(["10473399"]);

describe("lista de Vendas e cópias do Mercado Phone", () => {
  it("reconhece a cópia cancelada que já está no histórico", () => {
    expect(
      isReplacedMercadoPhoneCopy({ id: "copia", status: "cancelada" }, remoteBySale, history),
    ).toBe(true);
  });

  it("não esconde cancelada sem venda no histórico, venda comum ou cópia concluída", () => {
    expect(
      isReplacedMercadoPhoneCopy(
        { id: "sem-historico", status: "cancelada" },
        remoteBySale,
        history,
      ),
    ).toBe(false);
    expect(
      isReplacedMercadoPhoneCopy({ id: "pdv", status: "cancelada" }, remoteBySale, history),
    ).toBe(false);
    expect(
      isReplacedMercadoPhoneCopy({ id: "copia", status: "concluida" }, remoteBySale, history),
    ).toBe(false);
  });

  it("esconde a cópia em Todas, mas mostra no filtro Canceladas", () => {
    const copia = { id: "copia", status: "cancelada" };
    expect(showGestaoSale(copia, "todas", remoteBySale, history)).toBe(false);
    expect(showGestaoSale(copia, "cancelada", remoteBySale, history)).toBe(true);
    expect(showGestaoSale(copia, "concluida", remoteBySale, history)).toBe(false);
  });

  it("mantém as demais vendas do PDV conforme o filtro", () => {
    expect(showGestaoSale({ id: "pdv", status: "concluida" }, "todas", remoteBySale, history)).toBe(
      true,
    );
    expect(showGestaoSale({ id: "pdv", status: "cancelada" }, "todas", remoteBySale, history)).toBe(
      true,
    );
    expect(
      showGestaoSale({ id: "pdv", status: "concluida" }, "cancelada", remoteBySale, history),
    ).toBe(false);
  });
});
