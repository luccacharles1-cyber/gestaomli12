import { describe, expect, it } from "vitest";
import { safeHref } from "./safe-url";

describe("safeHref", () => {
  it("aceita só http(s)", () => {
    expect(safeHref("https://suporte.exemplo/x")).toBe("https://suporte.exemplo/x");
    expect(safeHref(" http://a.b ")).toBe("http://a.b");
    for (const bad of [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      " data:text/html,x",
      "//evil",
      "",
      null,
      undefined,
    ])
      expect(safeHref(bad)).toBeUndefined();
  });
});
