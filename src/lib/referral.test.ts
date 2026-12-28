import { describe, expect, it } from "vitest";
import { clearReferral, keepReferral, referralLink, storedReferral, whatsappShareUrl } from "./referral";

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}
const now = Date.parse("2026-12-28T12:00:00Z");
const inDays = (d: number) => new Date(now + d * 86_400_000).toISOString();

describe("indicação guardada no navegador", () => {
  it("mantém a primeira indicação enquanto está no prazo", () => {
    const s = memory();
    keepReferral({ token: "primeiro", expires_at: inDays(30) }, s, now);
    keepReferral({ token: "segundo", expires_at: inDays(30) }, s, now);
    expect(storedReferral(s, now)).toBe("primeiro");
    clearReferral(s);
    expect(storedReferral(s, now)).toBeNull();
  });
  it("vencida deixa de valer e pode ser substituída", () => {
    const s = memory();
    keepReferral({ token: "velho", expires_at: inDays(-1) }, s, now);
    expect(storedReferral(s, now)).toBeNull();
    keepReferral({ token: "novo", expires_at: inDays(30) }, s, now);
    expect(storedReferral(s, now)).toBe("novo");
  });
  it("conteúdo corrompido ou navegador sem armazenamento não quebra o cadastro", () => {
    const s = memory();
    s.setItem("mli.referral", "{x");
    expect(storedReferral(s, now)).toBeNull();
    expect(storedReferral(null, now)).toBeNull();
  });
});

describe("link", () => {
  it("usa o domínio configurado, senão o atual", () => {
    expect(referralLink("ABCDEFGH23", "http://localhost:8080", "https://loja.exemplo/")).toBe("https://loja.exemplo/cadastro?ref=ABCDEFGH23");
    expect(referralLink("ABCDEFGH23", "https://atual.exemplo")).toBe("https://atual.exemplo/cadastro?ref=ABCDEFGH23");
  });
  it("leva a mensagem e o link para o WhatsApp", () => {
    const text = new URL(whatsappShareUrl("https://x.exemplo/cadastro?ref=A")).searchParams.get("text");
    expect(text).toBe("Conheça o Gestão MLI e organize sua loja em um só lugar. Cadastre sua empresa pelo meu link: https://x.exemplo/cadastro?ref=A");
  });
});
