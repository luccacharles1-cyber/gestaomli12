import { describe, expect, it, vi } from "vitest";

vi.mock("./mercado-phone.server", () => ({
  mpSalesRange: vi.fn(async () => ({ ok: true, items: [] })),
  inventoryAll: vi.fn(),
}));

import { runMercadoPhoneImport } from "./mercado-phone-import-run.server";
import * as mp from "./mercado-phone.server";

// Cliente admin falso: só o necessário para as rodadas sem vendas novas.
function fakeAdmin(opts: { state: { import_from: string } | null; claim: boolean }) {
  const updates: unknown[] = [];
  const chain = (table: string) => {
    const q = {
      select: () => q,
      eq: () => q,
      in: () => q,
      limit: () => q,
      maybeSingle: async () => ({
        data: table === "mercado_phone_import_state" ? opts.state : null,
        error: null,
      }),
      update: (v: unknown) => {
        updates.push(v);
        return q;
      },
      then: (r: (v: { data: unknown[]; error: null }) => unknown) => r({ data: [], error: null }),
    };
    return q;
  };
  return { admin: { from: chain, rpc: async () => ({ data: opts.claim, error: null }) }, updates };
}

describe("runMercadoPhoneImport", () => {
  it("does nothing until the owner sets the start date", async () => {
    const { admin } = fakeAdmin({ state: null, claim: true });
    expect(
      await runMercadoPhoneImport({ admin, storeId: "s", actorId: "u", minInterval: "2 minutes" }),
    ).toEqual({ ran: false, reason: "not_configured", summary: null });
  });

  it("skips a round when another one ran less than the minimum interval ago", async () => {
    const { admin } = fakeAdmin({ state: { import_from: "2026-12-01" }, claim: false });
    expect(
      await runMercadoPhoneImport({ admin, storeId: "s", actorId: "u", minInterval: "2 minutes" }),
    ).toEqual({ ran: false, reason: "recent", summary: null });
    expect(mp.mpSalesRange).not.toHaveBeenCalled();
  });

  it("reads Mercado Phone from the configured date and records an empty round", async () => {
    const { admin, updates } = fakeAdmin({ state: { import_from: "2026-12-01" }, claim: true });
    const r = await runMercadoPhoneImport({
      admin,
      storeId: "s",
      actorId: "u",
      minInterval: "2 minutes",
    });
    expect(r).toMatchObject({ ran: true, summary: { found: 0, imported: 0, errors: 0 } });
    expect(vi.mocked(mp.mpSalesRange).mock.calls[0]?.[0]).toBe("2026-12-01");
    expect(updates).toHaveLength(1);
  });
});
