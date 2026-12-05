import { describe, expect, it } from "vitest";
import { cleanLine, dailySeries, periodRange, shortDescription, soldItems, summary, type SaleLine, type SellerSalesResult } from "./seller-dashboard";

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
  it("limpa nomes do Mercado Phone: categoria, código Id, IMEI e marca", () => {
    expect(cleanLine({ kind: "acessorio", name: "Acessorios - PELICULA 3D - Id: 10624206", detail: null, qty: 2, price: 0 }).name).toBe("PELICULA 3D");
    expect(cleanLine({ kind: "acessorio", name: "CARREGADOR - CABO DUAL SHOCK - (TIPO C - TIPO C ) 1,2M - Id: 12511626", detail: null, qty: 1, price: 0 }).name).toBe("CABO DUAL SHOCK - (TIPO C - TIPO C ) 1,2M");
    expect(cleanLine({ kind: "aparelho", name: "Celular - IPHONE 18 PRO MAX - IMEI: 350538378421692 - IMEI 2: 350538378191790 - NOVO - 256GB - AZUL - APPLE", detail: null, qty: 1, price: 9000 }))
      .toEqual({ name: "IPHONE 18 PRO MAX 256GB", detail: "AZUL · novo" });
    expect(cleanLine({ kind: "aparelho", name: "IPHONE 15 PRO MAX 256 GB", detail: "Titânio Natural · seminovo · bateria 85%", qty: 1, price: 4450 }))
      .toEqual({ name: "IPHONE 15 PRO MAX 256 GB", detail: "Titânio Natural · seminovo · bateria 85%" });
    expect(cleanLine({ kind: "aparelho", name: "IPHONE 17 PRO MAX", detail: "SEMINOVO · bateria 97%", qty: 1, price: 7250 }).detail).toBe("seminovo · bateria 97%");
  });
  it("agrupa aparelhos e acessórios vendidos, com brindes separados", () => {
    const sale = (lines: SaleLine[]) => ({ origin: "mercado_phone" as const, id: "x", day: "2026-12-01", number: "1", client: "", total: 0, items: 0, description: null, lines });
    const r = soldItems([
      sale([{ kind: "aparelho", name: "IPHONE 15 128 GB", detail: null, qty: 1, price: "2900.00" }, { kind: "acessorio", name: "Acessorios - PELICULA 3D - Id: 1", detail: null, qty: 1, price: 0 }]),
      sale([{ kind: "aparelho", name: "IPHONE 15 128 GB", detail: null, qty: 1, price: 3000 }, { kind: "acessorio", name: "Acessorios - PELICULA 3D - Id: 2", detail: null, qty: 2, price: "30.00" }, { kind: "acessorio", name: "CARREGADOR - FONTE 20W", detail: null, qty: 1, price: 120 }]),
    ]);
    expect(r.devices).toEqual([{ name: "IPHONE 15 128 GB", qty: 2, revenueCents: 590000, gifts: 0 }]);
    expect(r.accessories[0]).toEqual({ name: "PELICULA 3D", qty: 3, revenueCents: 6000, gifts: 1 });
    expect(r.accessories[1]!.name).toBe("FONTE 20W");
  });
});
