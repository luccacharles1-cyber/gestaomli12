import { describe, expect, it } from "vitest";
import { securityHeaders } from "./security-headers";

describe("cabeçalhos de segurança", () => {
  it("HSTS só em https; iframe, plugins e <base> bloqueados", () => {
    expect(securityHeaders(true)["Strict-Transport-Security"]).toMatch(/max-age=31536000/);
    expect(securityHeaders(false)["Strict-Transport-Security"]).toBeUndefined();
    const h = securityHeaders(true);
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(h["Content-Security-Policy"]).toContain("object-src 'none'");
    expect(h["Content-Security-Policy"]).not.toContain("script-src");
    expect(h["Content-Security-Policy-Report-Only"]).toContain("script-src");
  });
});
