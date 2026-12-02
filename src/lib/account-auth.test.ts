import { describe, expect, it, vi } from "vitest";
import { emailReturnUrl, endAccountSession, normalizeEmailCode, passwordLogin, safeAccountRedirect } from "./account-auth";

describe("Account authentication", () => {
  it("does not authenticate with only an email", async () => {
    const signIn = vi.fn();
    expect((await passwordLogin("person@example.com", "", signIn)).error).not.toBeNull();
    expect(signIn).not.toHaveBeenCalled();
  });
  it("passes the password to the existing authentication service", async () => {
    const signIn = vi.fn().mockResolvedValue({ error: null });
    await passwordLogin(" person@example.com ", "correct-password", signIn);
    expect(signIn).toHaveBeenCalledWith({ email: "person@example.com", password: "correct-password" });
  });
  it("propagates rejection of an incorrect password", async () => {
    const signIn = vi.fn().mockResolvedValue({ error: { message: "Invalid login credentials" } });
    expect((await passwordLogin("person@example.com", "incorrect", signIn)).error?.message).toBe("Invalid login credentials");
  });
  it("preserves the invite return path", () => {
    expect(safeAccountRedirect("/convite/token-123")).toBe("/convite/token-123");
  });
  it("rejects off-site return addresses", () => {
    for (const path of ["//outside.example", "/\\outside.example", "https://outside.example", "/\n/outside.example"]) expect(safeAccountRedirect(path)).toBeUndefined();
  });
  it("cancels requests and clears account cache before sign-out and returning to login", async () => {
    const order: string[] = [];
    await endAccountSession({ cancelQueries: async () => { order.push("cancel"); }, clear: () => { order.push("cache"); } }, async () => { order.push("signout"); return { error: null }; }, () => { order.push("storage"); }, () => { order.push("login"); });
    expect(order).toEqual(["cancel", "cache", "signout", "storage", "login"]);
  });
  it("does not report a successful logout when authentication refuses it", async () => {
    const login = vi.fn();
    await expect(endAccountSession({ cancelQueries: async () => {}, clear: () => {} }, async () => ({ error: { message: "unavailable" } }), vi.fn(), login)).rejects.toThrow("unavailable");
    expect(login).not.toHaveBeenCalled();
  });
});
describe("retorno dos links de e-mail", () => {
  it("usa a origem aberta pelo usuário e leva para /app por padrão", () => {
    expect(emailReturnUrl("http://192.168.15.3:8080")).toBe("http://192.168.15.3:8080/auth?redirect=%2Fapp");
    expect(emailReturnUrl("https://gestao.exemplo.com/", "/app/estoque")).toBe("https://gestao.exemplo.com/auth?redirect=%2Fapp%2Festoque");
  });
  it("nunca aceita destino externo", () => {
    expect(emailReturnUrl("http://localhost:8080", "//evil.com")).toBe("http://localhost:8080/auth?redirect=%2Fapp");
  });
  it("normaliza o código do e-mail", () => {
    expect(normalizeEmailCode(" 123 456 ")).toBe("123456");
    expect(normalizeEmailCode("12345")).toBeNull();
  });
});
