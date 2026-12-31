import { describe, expect, it } from "vitest";
import { NO_PERIOD, pageWindow, periodLabel, presetPeriod, shiftPeriod } from "./sale-period";

describe("período da lista de vendas", () => {
  it("semana vai de segunda a domingo, virando o ano", () => {
    expect(presetPeriod("semana", "2026-12-31")).toEqual({ from: "2026-12-28", to: "2027-01-03" });
    expect(presetPeriod("semana", "2027-01-03")).toEqual({ from: "2026-12-28", to: "2027-01-03" });
  });
  it("mês cheio anda por mês; outro período anda o próprio tamanho", () => {
    const dez = presetPeriod("mes", "2026-12-31");
    expect(dez).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(shiftPeriod(dez, -1)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(shiftPeriod(dez, 1)).toEqual({ from: "2027-01-01", to: "2027-01-31" });
    expect(shiftPeriod(presetPeriod("hoje", "2026-12-31"), 1)).toEqual({ from: "2027-01-01", to: "2027-01-01" });
    expect(shiftPeriod({ from: "2026-12-28", to: "2027-01-03" }, -1)).toEqual({ from: "2026-12-21", to: "2026-12-27" });
    expect(shiftPeriod(NO_PERIOD, 1)).toEqual(NO_PERIOD);
  });
  it("rótulo e páginas", () => {
    expect(periodLabel(NO_PERIOD)).toBe("Todo o período");
    expect(periodLabel({ from: "2026-12-28", to: "2027-01-03" })).toBe("28/12/2026 – 03/01/2027");
    expect(pageWindow(1, 40)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(pageWindow(40, 40).at(-1)).toBe(40);
    expect(pageWindow(1, 2)).toEqual([1, 2]);
  });
});
