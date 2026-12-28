import { describe, expect, it } from "vitest";
import { authPasswordMessage, passwordError, PASSWORD_HINT } from "./password-policy";

describe("regras de senha", () => {
  it("aceita só com 8+ caracteres, maiúscula, minúscula e número", () => {
    expect(passwordError("Senha123")).toBeNull();
    expect(passwordError("Abcdefg9xyz")).toBeNull();
    expect(passwordError("Sen1a")).toBe("A senha precisa ter: pelo menos 8 caracteres.");
    expect(passwordError("senha1234")).toBe("A senha precisa ter: uma letra maiúscula (A–Z).");
    expect(passwordError("SENHASENHA")).toBe(
      "A senha precisa ter: uma letra minúscula (a–z) e um número (0–9).",
    );
    expect(passwordError("")).toBe(
      "A senha precisa ter: pelo menos 8 caracteres, uma letra maiúscula (A–Z), uma letra minúscula (a–z) e um número (0–9).",
    );
  });
  it("letra acentuada não conta, como no Supabase", () => {
    expect(passwordError("ÉÁsenha12")).toContain("maiúscula");
  });
  it("traduz a recusa do Supabase e deixa os outros erros passarem", () => {
    expect(
      authPasswordMessage({
        code: "weak_password",
        message: "Password should contain at least one character of each: abc...",
      }),
    ).toBe(PASSWORD_HINT);
    expect(authPasswordMessage({ message: "Password should be at least 8 characters." })).toBe(
      PASSWORD_HINT,
    );
    expect(
      authPasswordMessage({
        code: "same_password",
        message: "New password should be different from the old password.",
      }),
    ).toBe("A nova senha precisa ser diferente da atual.");
    expect(authPasswordMessage({ message: "Invalid login credentials" })).toBeNull();
    expect(authPasswordMessage(null)).toBeNull();
  });
});
