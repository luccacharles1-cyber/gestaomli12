import { describe, expect, it } from "vitest";
import { dailyRevenue, daysBetween, gestaoSaleProfit, historicalSaleProfit, lastMonths, monthGrid, shiftMonth, latestSales, monthDays, monthProjection, profitPercent, type GestaoSaleInput, type HistoricalSaleInput } from "./dashboard";

describe("projeção do mês", () => {
  it("conta os dias do mês e os já passados", () => {
    expect(monthDays("2026-12-02")).toEqual({ elapsed: 2, total: 31 });
    expect(monthDays("2026-02-28")).toEqual({ elapsed: 28, total: 28 });
    expect(monthDays("2028-02-10")).toEqual({ elapsed: 10, total: 29 });
  });

  it("bate com o Mercado Phone em 02/12/2026 (R$ 9.460 e R$ 1.530,65 em 2 dias, 4 vendas, 15 produtos)", () => {
    expect(monthProjection(946000, "2026-12-02")).toBe(14663000); // R$ 146.630,00
    expect(monthProjection(153065, "2026-12-02")).toBe(2372508); // R$ 23.725,08
    expect(monthProjection(4, "2026-12-02")).toBe(62);
    expect(monthProjection(15, "2026-12-02")).toBe(233);
  });

  it("sem valor não projeta", () => {
    expect(monthProjection(null, "2026-12-02")).toBeNull();
  });
});

describe("percentual de lucro", () => {
  it("usa uma casa decimal", () => {
    expect(profitPercent(61687, 285000)).toBe(21.6);
  });
  it("sem faturamento ou lucro desconhecido devolve null", () => {
    expect(profitPercent(100, 0)).toBeNull();
    expect(profitPercent(null, 1000)).toBeNull();
  });
});

const gestao = (over: Partial<GestaoSaleInput> = {}): GestaoSaleInput => ({
  id: "g1", created_at: "2026-12-02T09:38:00Z", receipt_number: 12, seller: "ana", client: "Cliente G",
  items_total: "3000.00", discount: "150.00", total: "2850.00",
  devices: [{ label: "IPHONE 14 PRO", cost: "2100.00" }],
  products: [{ name: "CAPA", quantity: 2, unit_cost: "10.00" }],
  ...over,
});
const hist = (over: Partial<HistoricalSaleInput> = {}): HistoricalSaleInput => ({
  id: "h1", sold_on: "2026-12-02", source_sale_id: "9934970", seller: "HIENDOR", client: "Cliente H",
  items_total: "2850.00", discount: "0", total: "2850.00",
  items: [{ description: "IPHONE 14 PRO", quantity: 1, unit_cost: null }],
  informedProfit: "616.87",
  ...over,
});

describe("lucro por venda", () => {
  it("Gestão: total menos custo de aparelhos e produtos", () => {
    expect(gestaoSaleProfit(gestao())).toBe(285000 - 210000 - 2000);
  });
  it("Gestão: falta de custo deixa o lucro desconhecido", () => {
    expect(gestaoSaleProfit(gestao({ devices: [{ label: "x", cost: null }] }))).toBeNull();
    expect(gestaoSaleProfit(gestao({ products: [{ name: "x", quantity: 1, unit_cost: null }] }))).toBeNull();
  });
  it("histórico: lucro informado tem prioridade; senão total − custos se todos têm custo", () => {
    expect(historicalSaleProfit(hist())).toBe(61687);
    expect(historicalSaleProfit(hist({ informedProfit: null, items: [{ description: "a", quantity: 2, unit_cost: "1000.00" }] }))).toBe(285000 - 200000);
    expect(historicalSaleProfit(hist({ informedProfit: null }))).toBeNull();
    expect(historicalSaleProfit(hist({ informedProfit: null, items: [] }))).toBeNull();
  });
});

describe("últimas vendas", () => {
  it("junta as origens, mais recentes primeiro; histórico do mesmo dia depois das vendas com horário", () => {
    const rows = latestSales(
      [gestao(), gestao({ id: "g0", created_at: "2026-12-01T15:00:00Z", receipt_number: 11 })],
      [hist(), hist({ id: "h2", source_sale_id: "9934999" }), hist({ id: "h3", sold_on: "2026-11-30", source_sale_id: "9914179" })],
      true,
    );
    expect(rows.map((r) => r.key)).toEqual(["s-g1", "h-h2", "h-h1", "s-g0", "h-h3"]);
    expect(rows[0]).toMatchObject({ code: "#12", seller: "ana", products: "IPHONE 14 PRO; CAPA (2x)", itemsCents: 300000, discountCents: 15000, totalCents: 285000 });
    expect(rows[2]).toMatchObject({ code: "9934970", dateLabel: "02/12/2026", profitCents: 61687 });
  });
  it("sem permissão de custo não mostra lucro e respeita o limite", () => {
    const rows = latestSales([gestao()], [hist()], false, 1);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.profitCents).toBeNull();
  });
});

describe("últimos meses", () => {
  it("vira o ano e termina o mês atual em hoje", () => {
    const months = lastMonths("2026-02-10", 3);
    expect(months).toEqual([
      { key: "2025-12", label: "dez/25", from: "2025-12-01", to: "2025-12-31", partial: false },
      { key: "2026-01", label: "jan/26", from: "2026-01-01", to: "2026-01-31", partial: false },
      { key: "2026-02", label: "fev/26", from: "2026-02-01", to: "2026-02-10", partial: true },
    ]);
  });
});

describe("faturamento por dia", () => {
  it("agrupa no dia de Brasília e completa dias sem venda com zero", () => {
    const rows = dailyRevenue("2026-12-27", "2026-12-29",
      [
        { created_at: "2026-12-28T02:30:00Z", total: "100.10" }, // 27/12 23:30 em Brasília
        { created_at: "2026-12-28T15:00:00Z", total: 50 },
      ],
      [{ sold_on: "2026-12-28", total: "0.90" }, { sold_on: "2026-11-01", total: 999 }]);
    expect(rows.map((r) => [r.day, r.cents, r.count])).toEqual([
      ["2026-12-27", 10010, 1], ["2026-12-28", 5090, 2], ["2026-12-29", 0, 0],
    ]);
    expect(rows[0]!.label).toBe("dom");
  });
  it("períodos longos usam dia/mês no rótulo", () => {
    const rows = dailyRevenue("2026-12-01", "2026-12-10", [], []);
    expect(rows).toHaveLength(10);
    expect(rows[0]!.label).toBe("01/12");
  });
  it("conta os dias atravessando meses", () => {
    expect(daysBetween("2026-02-27", "2026-03-02")).toEqual(["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
    expect(daysBetween("2026-03-02", "2026-03-01")).toEqual([]);
  });
});

describe("calendário do mês", () => {
  it("monta semanas de domingo a sábado com as pontas de fora do mês", () => {
    const weeks = monthGrid("2026-12");
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    expect(weeks[0]![0]).toEqual({ day: "2026-11-29", inMonth: false });
    expect(weeks[0]![2]).toEqual({ day: "2026-12-01", inMonth: true });
    expect(weeks.at(-1)!.at(-1)).toEqual({ day: "2027-01-02", inMonth: false });
    expect(weeks.flat().filter((d) => d.inMonth)).toHaveLength(31);
  });
  it("anda de mês e de ano", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  });
});
