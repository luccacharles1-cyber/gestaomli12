import { afterEach, describe, expect, it, vi } from "vitest";
import { dbError, GENERIC_ERROR, publicDbMessage } from "./public-error";

describe("erros do banco na tela", () => {
  afterEach(() => vi.restoreAllMocks());
  it("passa só os avisos escritos nas funções do banco", () => {
    expect(
      publicDbMessage({ code: "P0001", message: "Sem permissão para registrar vendas." }),
    ).toBe("Sem permissão para registrar vendas.");
    expect(
      publicDbMessage({
        code: "42501",
        message: 'new row violates row-level security policy for table "messages"',
      }),
    ).toBe("Sem permissão para esta ação.");
  });
  it("esconde detalhes internos (tabela, restrição, coluna)", () => {
    expect(
      publicDbMessage({
        code: "23505",
        message: 'duplicate key value violates unique constraint "messages_client_token_key"',
      }),
    ).toBe(GENERIC_ERROR);
    expect(publicDbMessage({ code: "42703", message: 'column "x" does not exist' })).toBe(
      GENERIC_ERROR,
    );
    expect(publicDbMessage({ message: "fetch failed" }, "Falhou.")).toBe("Falhou.");
    expect(publicDbMessage(null)).toBe(GENERIC_ERROR);
  });
  it("registra o detalhe só no log do servidor", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const e = dbError("teste", {
      code: "23505",
      message: 'duplicate key value violates unique constraint "x"',
    });
    expect(e.message).toBe(GENERIC_ERROR);
    expect(log).toHaveBeenCalledWith(
      "[teste]",
      "23505",
      expect.stringContaining("unique constraint"),
    );
  });
});
