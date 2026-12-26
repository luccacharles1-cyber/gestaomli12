import { describe, expect, it } from "vitest";
import { contractPayments, parseDecimal, payback, simulatePayback, type PaybackInput } from "./mdm-payback";

const base: PaybackInput = { costCents: 300000, downPct: 20, ratePct: 3, installments: 12, recoverIn: 4 };
const ok = (i: Partial<PaybackInput>) => {
  const r = simulatePayback({ ...base, ...i });
  if ("error" in r) throw new Error(r.error);
  return r;
};

describe("calculadora de payback do MDM", () => {
  it("acha o preço que devolve o custo na parcela escolhida", () => {
    const { result: r, financedCents } = ok({});
    expect(r).toMatchObject({ downCents: 106636, installmentCents: 48342, totalCents: 686740, profitCents: 386740, recoveredAt: 4 });
    expect(financedCents).toBe(426540);
    expect(r.markupPct).toBeCloseTo(128.9, 1);
    expect(r.marginPct).toBeCloseTo(56.3, 1);
    expect(r.rows).toHaveLength(13);
    expect(r.rows[3]!.missing).toBeGreaterThan(0);
  });
  it("sempre recupera exatamente no prazo pedido", () => {
    for (const costCents of [9999, 123457, 300000, 899990])
      for (const installments of [1, 7, 12, 24])
        for (const downPct of [0, 12.5, 35])
          for (const ratePct of [0, 2.75, 8])
            for (let recoverIn = downPct ? 0 : 1; recoverIn <= installments; recoverIn++)
              expect(ok({ costCents, installments, downPct, ratePct, recoverIn }).result.recoveredAt).toBe(recoverIn);
  });
  it("sem juros e recuperando na última parcela, não há lucro além do arredondamento", () => {
    expect(ok({ ratePct: 0, recoverIn: 12 }).result.profitCents).toBeLessThanOrEqual(13);
  });
  it("explica o dado que falta ou está fora do limite", () => {
    for (const i of [{ costCents: null }, { costCents: 0 }, { downPct: 100 }, { ratePct: null }, { installments: 25 }, { installments: 0 }, { installments: 2.5 }, { recoverIn: 13 }, { downPct: 0, recoverIn: 0 }])
      expect(simulatePayback({ ...base, ...i })).toHaveProperty("error");
  });
  it("lê decimal com vírgula ou ponto", () => {
    expect([parseDecimal("3,5"), parseDecimal("3.5"), parseDecimal(""), parseDecimal("-1"), parseDecimal("x")]).toEqual([3.5, 3.5, null, null, null]);
  });
});

describe("venda já feita", () => {
  it("usa o valor da parcela combinado ou divide o saldo", () => {
    expect(contractPayments({ modality: "venda_parcelada", amount: 1000, down_payment: 100, installments: 3, installment_value: 320 })).toEqual({ downCents: 10000, parts: [32000, 32000, 32000] });
    const p = contractPayments({ modality: "venda_parcelada", amount: "1100.00", down_payment: "100.00", installments: 3, installment_value: null })!;
    expect(p.parts.reduce((a, b) => a + b, 0)).toBe(100000);
  });
  it("ignora locação e contrato sem valores", () => {
    expect(contractPayments({ modality: "locacao", amount: 1000, installments: 3, installment_value: 320 })).toBeNull();
    expect(contractPayments({ modality: "outra", amount: null, installments: 3 })).toBeNull();
    expect(contractPayments({ modality: "venda_parcelada", amount: 1000, installments: null })).toBeNull();
  });
  it("mostra prejuízo e custo não recuperado", () => {
    expect(payback(100000, 20000, [30000, 30000])).toMatchObject({ profitCents: -20000, recoveredAt: null });
  });
});
