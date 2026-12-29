import { describe, expect, it } from "vitest";
import { corsHeadersFor, csrfAllowed, isAppOrigin, serverFnUrl } from "./app-origins";

const SITE = "https://gestaomli12.netlify.app";
const h = (secFetchSite: string | null, origin: string | null, referer: string | null = null) => ({
  secFetchSite,
  origin,
  referer,
});

describe("proteção entre sites das server functions", () => {
  it("aceita o próprio site", () => {
    expect(csrfAllowed(h("same-origin", SITE), SITE)).toBe(true);
    expect(csrfAllowed(h(null, SITE), SITE)).toBe(true);
    expect(csrfAllowed(h(null, null, `${SITE}/app`), SITE)).toBe(true);
  });
  it("aceita só as telas dos aplicativos", () => {
    expect(csrfAllowed(h("cross-site", "capacitor://localhost"), SITE)).toBe(true);
    expect(csrfAllowed(h("cross-site", "https://localhost"), SITE)).toBe(true);
    expect(csrfAllowed(h(null, "capacitor://localhost"), SITE)).toBe(true);
  });
  it("recusa outro site, inclusive parecidos", () => {
    expect(csrfAllowed(h("cross-site", "https://evil.example"), SITE)).toBe(false);
    expect(csrfAllowed(h("cross-site", "https://localhost.evil.example"), SITE)).toBe(false);
    expect(csrfAllowed(h("cross-site", "http://localhost"), SITE)).toBe(false);
    expect(csrfAllowed(h("same-site", "https://outro.netlify.app"), SITE)).toBe(false);
    expect(csrfAllowed(h(null, "https://evil.example"), SITE)).toBe(false);
    expect(csrfAllowed(h(null, null, "https://evil.example/x"), SITE)).toBe(false);
    expect(csrfAllowed(h(null, null, null), SITE)).toBe(false);
  });
});

describe("CORS", () => {
  const req = (path: string, origin?: string) =>
    new Request(`${SITE}${path}`, { headers: origin ? { Origin: origin } : {} });
  it("libera só server functions para as origens dos apps, sem cookies", () => {
    const c = corsHeadersFor(req("/_serverFn/abc", "capacitor://localhost"))!;
    expect(c["Access-Control-Allow-Origin"]).toBe("capacitor://localhost");
    expect(c["Access-Control-Allow-Credentials"]).toBeUndefined();
    expect(c["Vary"]).toBe("Origin");
  });
  it("nada para outros sites, outras rotas ou sem origem", () => {
    expect(corsHeadersFor(req("/_serverFn/abc", "https://evil.example"))).toBeNull();
    expect(corsHeadersFor(req("/api/public/whatsapp/webhook", "capacitor://localhost"))).toBeNull();
    expect(corsHeadersFor(req("/app", "https://localhost"))).toBeNull();
    expect(corsHeadersFor(req("/_serverFn/abc"))).toBeNull();
  });
  it("origens reconhecidas", () => {
    expect(isAppOrigin("capacitor://localhost")).toBe(true);
    expect(isAppOrigin(null)).toBe(false);
    expect(isAppOrigin("capacitor://evil")).toBe(false);
  });
});

describe("endereço das server functions no app", () => {
  it("só as chamadas relativas a /_serverFn/ vão para o site", () => {
    expect(serverFnUrl("/_serverFn/abc?x=1", `${SITE}/`)).toBe(`${SITE}/_serverFn/abc?x=1`);
    expect(serverFnUrl("https://wcciiybzpaajrxilgiuj.supabase.co/rest/v1/x", SITE)).toBe(
      "https://wcciiybzpaajrxilgiuj.supabase.co/rest/v1/x",
    );
    expect(serverFnUrl("/outra", SITE)).toBe("/outra");
  });
});
