import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./mercado-phone.server", () => ({ mpSalesRange: vi.fn(), inventoryAll: vi.fn() }));

import * as mp from "./mercado-phone.server";
import { runMirror } from "./mercado-phone-mirror-run.server";
import {
  isConcluded,
  parseDescription,
  toMirrorSale,
  toMirrorStock,
  type MirrorInv,
} from "./mercado-phone-mirror";
import type { SourceItem } from "./stock-migration";

const phone = {
  id: 10,
  imei: "355727335887930",
  imei2: "355727335872825",
  serialNumber: "SN1",
  aparelhoDescricao: "IPHONE 12",
  nome: null,
  descricao: "10 - IPHONE 12 - PRETO - 64GB -  Estado: SEMINOVO -  IMEI: 355727335887930",
  tipoProdutoDescricao: "Celular",
  custo: 1000,
};
const film = {
  id: 20,
  imei: null,
  imei2: null,
  serialNumber: null,
  aparelhoDescricao: "PELICULA 3D",
  nome: null,
  descricao: null,
  tipoProdutoDescricao: "Acessorios",
  custo: 2.2,
};
const inv = new Map<number, MirrorInv>([
  [10, phone],
  [20, film],
]);
// Troca + acréscimo: pagamentos (6000) maiores que o total (1550), recusada pela importação antiga.
const sale = {
  id: 77,
  dataVenda: "2026-12-28 21:17:00",
  status: "Concluído",
  totalVenda: 1550,
  vendedorNome: "HIENDOR",
  cliente: { nome: "CLIENTE TESTE", telefone: "31999990000" },
  itens: [
    { produtoId: 10, quantidade: 1, valorUnitario: 1550 },
    { produtoId: 20, quantidade: 2, valorUnitario: 0 },
  ],
  pagamentos: [
    { formaPagamentoDescricao: "PIX", valor: 5000 },
    { formaPagamentoDescricao: "APARELHO", valor: 1000 },
  ],
};

describe("toMirrorSale", () => {
  it("keeps gifts with cost and accepts payments above the total", () => {
    const m = toMirrorSale(sale, inv);
    expect(m).toMatchObject({
      remote_id: "77",
      sold_on: "2026-12-28",
      total: 1550,
      payment_method: "PIX e APARELHO",
    });
    expect(m.items[0]).toMatchObject({ kind: "aparelho", imei: phone.imei, unit_cost: 1000 });
    expect(m.items[1]).toMatchObject({
      kind: "produto",
      quantity: 2,
      unit_price: 0,
      unit_cost: 2.2,
    });
    expect(m.items[1]!.description).toContain("Id: 20");
  });
  it("only counts concluded sales", () => {
    expect(isConcluded({ status: "Concluído" })).toBe(true);
    expect(isConcluded({ status: "Cancelado" })).toBe(false);
  });
});

describe("toMirrorStock", () => {
  it("reads color, storage and condition from the description", () => {
    expect(parseDescription(phone.descricao)).toEqual({
      storage: "64 GB",
      color: "PRETO",
      condition: "seminovo",
    });
    expect(parseDescription("20 - PELICULA")).toEqual({
      storage: null,
      color: null,
      condition: null,
    });
  });
  it("splits devices and accessories and drops items without balance", () => {
    const base = {
      codigoProduto: null,
      sku: null,
      precoVenda: null,
      dataEntrada: "2026-11-27",
      saudeBateria: 84,
    };
    const rows = toMirrorStock([
      { ...base, ...phone, quantidade: 1 },
      { ...base, ...film, quantidade: 5 },
      { ...base, ...film, id: 21, quantidade: 0 },
    ] as SourceItem[]);
    expect(rows.map((r) => [r.kind, r.ref, r.quantity])).toEqual([
      ["aparelho", "mp:10", 1],
      ["acessorio", "mp:20", 5],
    ]);
    expect(rows[0]).toMatchObject({ battery: 84, storage: "64 GB", cost: 1000 });
  });
});

describe("runMirror", () => {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  let known: { source_sale_id: string; mirror_hash: string | null }[] = [];
  const admin = {
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        in: async () => ({ data: known, error: null }),
      };
      return q;
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === "mp_mirror_sale") return { data: { status: "criada" }, error: null };
      if (fn === "mp_mirror_stock") return { data: { problems: [] }, error: null };
      return { data: 0, error: null };
    },
  };
  const run = () => runMirror({ admin, storeId: "s", from: "2026-12-01", to: "2026-12-29" });
  const stock = (complete = true) => ({ complete, items: [], error: complete ? null : "429" });
  beforeEach(() => {
    calls.length = 0;
    known = [];
    vi.mocked(mp.mpSalesRange).mockResolvedValue({ ok: true, complete: true, items: [sale] });
    vi.mocked(mp.inventoryAll).mockReset();
    vi.mocked(mp.inventoryAll).mockResolvedValue(stock() as never);
  });

  it("writes the sale, then checks cancellations, then the stock", async () => {
    expect(await run()).toMatchObject({ found: 1, imported: 1, error: null });
    expect(calls.map((c) => c.fn)).toEqual([
      "mp_mirror_sale",
      "mp_mirror_remove_missing",
      "mp_mirror_stock",
    ]);
  });
  it("skips unchanged sales and rewrites edited ones", async () => {
    await run();
    known = [{ source_sale_id: "77", mirror_hash: calls[0]!.args["_hash"] as string }];
    calls.length = 0;
    expect(await run()).toMatchObject({ skipped: 1, imported: 0 });
    expect(calls.map((c) => c.fn)).not.toContain("mp_mirror_sale");
    vi.mocked(mp.mpSalesRange).mockResolvedValue({
      ok: true,
      complete: true,
      items: [{ ...sale, totalVenda: 1600 }],
    });
    await run();
    expect(calls.map((c) => c.fn)).toContain("mp_mirror_sale");
  });
  it("sends cancelled sales out of the kept list", async () => {
    vi.mocked(mp.mpSalesRange).mockResolvedValue({
      ok: true,
      complete: true,
      items: [sale, { ...sale, id: 78, status: "Cancelado" }],
    });
    await run();
    expect(calls.find((c) => c.fn === "mp_mirror_remove_missing")!.args["_ids"]).toEqual([77]);
  });
  it("changes nothing when a read is incomplete", async () => {
    vi.mocked(mp.mpSalesRange).mockResolvedValue({ ok: true, complete: false, items: [sale] });
    expect((await run()).error).toMatch(/Nada foi alterado/);
    vi.mocked(mp.mpSalesRange).mockResolvedValue({ ok: true, complete: true, items: [sale] });
    vi.mocked(mp.inventoryAll).mockResolvedValue(stock(false) as never);
    expect((await run()).error).toMatch(/indisponível/);
    expect(calls).toEqual([]);
  });
});
