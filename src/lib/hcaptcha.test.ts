import { describe, expect, it } from "vitest";
import { captchaErrorMessage, hcaptchaSiteKey, HCAPTCHA_SCRIPT, withCaptcha } from "./hcaptcha";

describe("hCaptcha", () => {
  it("aceita só uma Site Key no formato do hCaptcha; vazia desliga o captcha", () => {
    expect(hcaptchaSiteKey(" 14e673b4-5e3c-445a-8544-6e2ec42cfe4e ")).toBe("14e673b4-5e3c-445a-8544-6e2ec42cfe4e");
    expect(hcaptchaSiteKey("")).toBeNull();
    expect(hcaptchaSiteKey(null)).toBeNull();
    expect(hcaptchaSiteKey("0x1234secret")).toBeNull();
  });

  it("envia captchaToken só quando existe, sem perder as outras opções", () => {
    expect(withCaptcha({ emailRedirectTo: "https://x/auth" }, "tok")).toEqual({ emailRedirectTo: "https://x/auth", captchaToken: "tok" });
    expect(withCaptcha({ emailRedirectTo: "https://x/auth" }, null)).toEqual({ emailRedirectTo: "https://x/auth" });
  });

  it("traduz a recusa do captcha e deixa os outros erros como estão", () => {
    expect(captchaErrorMessage("captcha protection: request disallowed (invalid-input-response)")).toMatch(/verificação de segurança/);
    expect(captchaErrorMessage("Invalid login credentials")).toBeNull();
  });

  it("carrega o script oficial em modo explícito, em português", () => {
    expect(HCAPTCHA_SCRIPT).toBe("https://js.hcaptcha.com/1/api.js?render=explicit&recaptchacompat=off&hl=pt-BR");
  });
});
