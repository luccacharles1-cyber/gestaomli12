import { describe, expect, it } from "vitest";
import type { MdmPlan } from "./mdm";
import { packageTerms, packagesFor, priceLabel, quote, tiers } from "./mdm-packages";

const make = (term: number, single: number, pack: number) => [1, 10, 20, 30, 50].map((q) => ({
  id: `${term}-${q}`, name: "", device_limit: q, monthly_price: ((q >= 10 ? pack : single) * q).toFixed(2), term_months: term, description: null, benefits: [], is_custom: false, recommended: q === 20, active: true, sort: 0,
}) as MdmPlan);
const plans = [...make(24, 249.99, 219.99), ...make(12, 150, 120), { ...make(12, 1, 1)[0]!, id: "mensal", term_months: null }];
const p12 = packagesFor(plans, 12), p24 = packagesFor(plans, 24);

describe("pacotes do MDM", () => {
  it("separa por prazo e ignora plano mensal", () => {
    expect(packageTerms(plans)).toEqual([12, 24]);
    expect(p12.map((p) => p.device_limit)).toEqual([1, 10, 20, 30, 50]);
  });
  it("12 meses: total, economia e cartão", () => {
    expect([1, 10, 20, 30, 50].map((q) => { const r = quote(p12, q, 4.3, 12)!; return [r.total, r.savings, r.installments, r.installment]; })).toEqual([
      [15000, 0, 1, 15645], [120000, 30000, 3, 41720], [240000, 60000, 6, 41720], [360000, 90000, 9, 41720], [600000, 150000, 12, 52150],
    ]);
    expect(quote(p12, 30, 4.3, 12)!.card).toBe(375480);
  });
  it("24 meses: total, economia e cartão", () => {
    expect([1, 10, 20, 30, 50].map((q) => { const r = quote(p24, q, 4.3, 12)!; return [r.total, r.savings, r.installments, r.installment]; })).toEqual([
      [24999, 0, 1, 26074], [219990, 30000, 3, 76483], [439980, 60000, 6, 76483], [659970, 90000, 9, 76483], [1099950, 150000, 12, 95604],
    ]);
  });
  it("quantidade avulsa usa o preço da faixa", () => {
    expect(quote(p12, 9, 4.3, 12)).toMatchObject({ unit: 15000, total: 135000, savings: 0 });
    expect(quote(p12, 15, 4.3, 12)).toMatchObject({ unit: 12000, total: 180000, savings: 45000 });
    expect([quote(p12, 0, 4.3, 12), quote(p12, 1001, 4.3, 12), quote([], 5, 4.3, 12)]).toEqual([null, null, null]);
    expect(tiers(p12)).toEqual([{ label: "1 a 9", unit: 15000 }, { label: "10 ou mais", unit: 12000 }]);
  });
  it("não chama pacote de mensalidade", () => {
    expect(priceLabel(1200, 12)).toMatch(/por 12 meses$/);
    expect(priceLabel(99.9, null)).toMatch(/\/mês$/);
  });
});
