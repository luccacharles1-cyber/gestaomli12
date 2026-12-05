import { describe, expect, it } from "vitest";
import { dailySeries, periodRange, shortDescription, summary, type SellerSalesResult } from "./seller-dashboard";

const result = (p: Partial<SellerSalesResult> = {}): SellerSalesResult => ({
  email: "samuel@teste", mp_seller_name: "SAMUEL", count: 2, revenue: "4100.50", items: 3,
  by_day: [{ day: "2026-12-03", count: 2, revenue: "4100.50" }],
  sales: [
    { origin: "mercado_phone", id: "a", day: "2026-12-03", number: "10001950", client: "Letícia", total: "3050.00", items: 2, description: null },
    { origin: "gestao", id: "b", day: "2026-12-03", number: "12", client: "", total: 1050.5, items: 1, description: null },
  ],
  leads_claimed: 4, deals_won: 1, ...p,
});

describe("Minhas vendas", () => {
  it("soma o faturamento em centavos e calcula o ticket médio", () => {
    expect(summary(result())).toEqual({ count: 2, revenueCents: 410050, ticketCents: 205025, items: 3 });
    expect(summary(result({ count: 0, revenue: 0, items: 0, sales: [], by_day: [] })).ticketCents).toBe(0);
  });
  it("períodos no calendário da loja", () => {
    expect(periodRange("hoje", "2026-12-05")).toEqual({ from: "2026-12-05", to: "2026-12-05" });
    expect(periodRange("7d", "2026-12-05")).toEqual({ from: "2026-11-29", to: "2026-12-05" });
    expect(periodRange("mes", "2026-12-05")).toEqual({ from: "2026-12-01", to: "2026-12-05" });
    expect(periodRange("mes-anterior", "2026-12-05")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(periodRange("mes-anterior", "2027-01-10")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });
  it("gráfico tem uma barra por dia, com zeros nos dias sem venda", () => {
    const s = dailySeries(result(), "2026-12-01", "2026-12-05");
    expect(s.map((d) => d.label)).toEqual(["01/12", "02/12", "03/12", "04/12", "05/12"]);
    expect(s[2]).toMatchObject({ revenue: 4100.5, count: 2 });
    expect(s[0]!.revenue).toBe(0);
  });
  it("descrição sem IMEI nem prefixo de categoria", () => {
    expect(shortDescription("Celular - IPHONE 15 - IMEI: 353177643760233 - IMEI 2: 353177643486938 - SEMINOVO - 128GB, 2x Acessório - PELÍCULA 3D"))
      .toBe("IPHONE 15 - SEMINOVO - 128GB, 2x PELÍCULA 3D");
    expect(shortDescription(null)).toBe("—");
  });
});
