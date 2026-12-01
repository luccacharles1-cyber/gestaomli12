import { describe, expect, it } from "vitest";
import {
  buildStockMigrationPlan,
  diffSources,
  entryDate,
  isDeviceItem,
  parseDeviceName,
  sourceHash,
  type AccessoryLine,
  type DeviceLine,
  type LocalAccessory,
  type LocalDevice,
  type SourceItem,
} from "./stock-migration";

const item = (o: Partial<SourceItem>): SourceItem => ({
  id: 1,
  codigoProduto: null,
  sku: null,
  nome: null,
  descricao: null,
  aparelhoDescricao: null,
  tipoProdutoDescricao: null,
  imei: null,
  imei2: null,
  serialNumber: null,
  quantidade: 1,
  precoVenda: null,
  saudeBateria: null,
  dataEntrada: null,
  custo: null,
  ...o,
});
const phone = (id: number, imei: string, o: Partial<SourceItem> = {}) =>
  item({
    id,
    imei,
    aparelhoDescricao: "IPHONE 15 PRO MAX 256GB AZUL SEMINOVO",
    tipoProdutoDescricao: "Celular",
    custo: 3800,
    precoVenda: 4500,
    saudeBateria: 88,
    dataEntrada: "2026-11-20T10:00:00",
    ...o,
  });
const dev = (o: Partial<LocalDevice>): LocalDevice => ({
  id: "d1",
  model: "iPhone 15 Pro Max",
  storage: "256 GB",
  imei1: null,
  imei2: null,
  serial_number: null,
  status: "disponivel",
  external_ref: null,
  sale_price: null,
  ...o,
});
const acc = (o: Partial<LocalAccessory>): LocalAccessory => ({
  id: "a1",
  name: "Película 3D",
  sku: null,
  quantity: 0,
  sale_price: null,
  external_ref: null,
  archived: false,
  ...o,
});
const devices = (p: ReturnType<typeof buildStockMigrationPlan>) =>
  p.lines.filter((l): l is DeviceLine => l.kind === "aparelho");
const accessories = (p: ReturnType<typeof buildStockMigrationPlan>) =>
  p.lines.filter((l): l is AccessoryLine => l.kind === "acessorio");

describe("stock migration plan · aparelhos", () => {
  it("creates one device per unit with model, capacity, colour, condition, battery, cost, price and entry date", () => {
    const [l] = devices(buildStockMigrationPlan([phone(10, "359164496557209")], [], []));
    expect(l).toMatchObject({ action: "criar", units: 1, sourceIds: [10] });
    expect(l!.data).toMatchObject({
      model: "iPhone 15 Pro Max",
      storage: "256 GB",
      color: "Azul",
      condition: "seminovo",
      battery_health: 88,
      imei1: "359164496557209",
      cost: 3800,
      sale_price: 4500,
      acquired_at: "2026-11-20",
      external_ref: "mp:10",
      category: "iPhone",
    });
  });

  it("reconciles an IMEI already registered in stock instead of creating it again", () => {
    const [l] = devices(
      buildStockMigrationPlan(
        [phone(10, "359164496557209")],
        [dev({ id: "d9", imei2: "359164496557209", sale_price: 4300 })],
        [],
      ),
    );
    expect(l).toMatchObject({ action: "conciliar", localId: "d9", localPrice: 4300 });
  });

  it("sends to review a device already sold in the Gestão, IMEI conflicts and duplicated IMEIs in the source", () => {
    const sold = devices(
      buildStockMigrationPlan(
        [phone(10, "359164496557209")],
        [dev({ imei1: "359164496557209", status: "vendido" })],
        [],
      ),
    );
    expect(sold[0]).toMatchObject({
      action: "revisao",
      reason: expect.stringContaining("vendido"),
    });
    const conflict = devices(
      buildStockMigrationPlan(
        [phone(10, "359164496557209", { imei2: "351812479799119" })],
        [dev({ id: "a", imei1: "359164496557209" }), dev({ id: "b", imei1: "351812479799119" })],
        [],
      ),
    );
    expect(conflict[0]).toMatchObject({
      action: "revisao",
      reason: expect.stringContaining("conflito"),
    });
    const twice = devices(
      buildStockMigrationPlan([phone(10, "359164496557209"), phone(11, "359164496557209")], [], []),
    );
    expect(twice.map((l) => l.action)).toEqual(["revisao", "revisao"]);
  });

  it("sends to review device rows with several units or no identifier, and uses serial number for iPads", () => {
    const p = buildStockMigrationPlan(
      [
        item({ id: 20, nome: "IPHONE 18 PRO", tipoProdutoDescricao: "Celular", quantidade: 1 }),
        item({ id: 21, nome: "IPHONE 13", tipoProdutoDescricao: "Celular", quantidade: 3 }),
        item({
          id: 22,
          nome: "IPAD 11 128GB",
          tipoProdutoDescricao: "IPAD",
          serialNumber: "DMPXK1ABCD",
        }),
      ],
      [],
      [],
    );
    expect(devices(p).map((l) => [l.action, l.data.category])).toEqual([
      ["revisao", "iPhone"],
      ["revisao", "iPhone"],
      ["criar", "iPad"],
    ]);
    expect(devices(p)[1]!.reason).toContain("3 unidades");
  });

  it("keeps screen protectors typed as Celular in Acessórios", () => {
    expect(isDeviceItem(item({ nome: "PELICULA 3D IPAD", tipoProdutoDescricao: "Celular" }))).toBe(
      false,
    );
    expect(isDeviceItem(item({ nome: "IPHONE 18 PRO", tipoProdutoDescricao: "Celular" }))).toBe(
      true,
    );
  });
});

describe("stock migration plan · acessórios", () => {
  it("does not group repeated names with different codes and groups rows with the same code, showing the result", () => {
    const p = buildStockMigrationPlan(
      [
        item({
          id: 30,
          nome: "TURU CASE",
          codigoProduto: "TC-15PM",
          descricao: "iPhone 15 Pro Max",
          quantidade: 4,
          custo: 10,
        }),
        item({
          id: 31,
          nome: "TURU CASE",
          codigoProduto: "TC-16",
          descricao: "iPhone 16",
          quantidade: 2,
          custo: 12,
        }),
        item({
          id: 32,
          nome: "TURU CASE",
          codigoProduto: "TC-16",
          descricao: "iPhone 16",
          quantidade: 3,
          custo: 14,
        }),
      ],
      [],
      [],
    );
    const ls = accessories(p);
    expect(ls.map((l) => [l.data.sku, l.data.quantity])).toEqual([
      ["TC-15PM", 4],
      ["TC-16", 5],
    ]);
    expect(ls[1]!.groupedFrom.map((g) => g.id)).toEqual([31, 32]);
    expect(ls[1]!.data.cost).toBe(13.2);
    expect(ls[0]!.warnings.join(" ")).toContain("separado pelo código TC-15PM");
  });

  it("keeps repeated names without code as separate items and flags them", () => {
    const ls = accessories(
      buildStockMigrationPlan(
        [
          item({ id: 40, nome: "TURU CASE", quantidade: 1 }),
          item({ id: 41, nome: "TURU CASE", quantidade: 2 }),
        ],
        [],
        [],
      ),
    );
    expect(ls).toHaveLength(2);
    expect(
      ls.every((l) => l.action === "criar" && l.warnings.some((w) => w.includes("sem código"))),
    ).toBe(true);
  });

  it("sends a code used with different names to review", () => {
    const ls = accessories(
      buildStockMigrationPlan(
        [item({ id: 50, nome: "CABO A", sku: "X1" }), item({ id: 51, nome: "CABO B", sku: "X1" })],
        [],
        [],
      ),
    );
    expect(ls[0]).toMatchObject({ action: "revisao" });
  });

  it("shows local and Mercado Phone balances for an accessory that already exists", () => {
    const [l] = accessories(
      buildStockMigrationPlan(
        [item({ id: 60, nome: "Película 3D", codigoProduto: "P3D", quantidade: 30 })],
        [],
        [acc({ id: "a7", sku: "P3D", quantity: 12, sale_price: 25 })],
      ),
    );
    expect(l).toMatchObject({
      action: "existente",
      localId: "a7",
      localQty: 12,
      units: 30,
      localPrice: 25,
    });
  });

  it("never invents a price: missing sale price stays null and is counted", () => {
    const p = buildStockMigrationPlan(
      [
        item({ id: 70, nome: "CAPA", quantidade: 2, custo: 8 }),
        phone(71, "353404359139802", { precoVenda: null }),
      ],
      [],
      [],
    );
    expect(p.summary.semPreco).toBe(2);
    expect(p.lines.every((l) => l.data.sale_price === null)).toBe(true);
    expect(accessories(p)[0]!.data.cost).toBe(8);
  });
});

describe("stock migration · totals, signature and changes", () => {
  it("counts products and units with stock only", () => {
    const p = buildStockMigrationPlan(
      [
        phone(1, "359164496557209"),
        item({ id: 2, nome: "CABO", quantidade: 5 }),
        item({ id: 3, nome: "ZERADO", quantidade: 0 }),
      ],
      [],
      [],
    );
    expect(p.summary).toMatchObject({
      produtos: 2,
      unidades: 6,
      novosItens: 2,
      novasUnidades: 6,
      conflitos: 0,
    });
  });

  it("changes the signature when a quantity changes and lists what changed", async () => {
    const a = [phone(1, "359164496557209"), item({ id: 2, nome: "CABO", quantidade: 5 })];
    const b = [
      phone(1, "359164496557209"),
      item({ id: 2, nome: "CABO", quantidade: 4 }),
      item({ id: 3, nome: "CAPA", quantidade: 1 }),
    ];
    expect(await sourceHash(a)).toBe(await sourceHash([...a].reverse()));
    expect(await sourceHash(a)).not.toBe(await sourceHash(b));
    expect(diffSources(a, b)).toEqual({
      added: [{ id: 3, name: "CAPA", quantity: 1 }],
      removed: [],
      changed: [{ id: 2, name: "CABO", before: 5, after: 4, detail: "quantidade 5 → 4" }],
    });
  });

  it("parses names and dates", () => {
    expect(parseDeviceName("IPHONE 16 PRO MAX 1TB TITANIO DESERTO")).toEqual({
      model: "iPhone 16 Pro Max",
      storage: "1 TB",
      color: "Titanio Deserto",
    });
    expect(entryDate("14/11/2026")).toBe("2026-11-14");
  });
});
