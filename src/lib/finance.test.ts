import { describe, expect, it } from "vitest";
import { addMonthsClamped, accountBalanceCents, buildSchedule, installmentStatus } from "./finance";
import { toCents } from "./money";

describe("crediário sem juros", () => {
  it("exemplo obrigatório: venda de R$ 3.000, entrada de R$ 600, 6 parcelas de R$ 400", () => {
    // Principal financiado = 3000 - 600 = 2400
    const schedule = buildSchedule(240000, 6, "2026-12-10");
    expect(schedule).toHaveLength(6);
    for (const p of schedule) expect(p.amountCents).toBe(40000);
    expect(schedule.reduce((a, p) => a + p.amountCents, 0)).toBe(240000);
  });

  it("diferença de centavos fica explicitamente na última parcela", () => {
    const schedule = buildSchedule(100000, 3, "2026-01-10");
    expect(schedule.map((p) => p.amountCents)).toEqual([33333, 33333, 33334]);
    expect(schedule.reduce((a, p) => a + p.amountCents, 0)).toBe(100000);
  });

  it("vencimento em mês sem o dia escolhido usa o último dia do mês", () => {
    expect(addMonthsClamped("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonthsClamped("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonthsClamped("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonthsClamped("2026-01-31", 2)).toBe("2026-03-31");
    const schedule = buildSchedule(30000, 3, "2026-01-31");
    expect(schedule.map((p) => p.dueDate)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
  });

  it("parcela com saldo após o vencimento fica vencida; paga e cancelada não mudam", () => {
    expect(installmentStatus({ status: "aberto", due_date: "2026-01-01" }, "2026-01-02")).toBe("vencido");
    expect(installmentStatus({ status: "parcial", due_date: "2026-01-01" }, "2026-01-02")).toBe("vencido");
    expect(installmentStatus({ status: "aberto", due_date: "2026-01-02" }, "2026-01-02")).toBe("aberto");
    expect(installmentStatus({ status: "pago", due_date: "2026-01-01" }, "2026-01-02")).toBe("pago");
    expect(installmentStatus({ status: "cancelado", due_date: "2026-01-01" }, "2026-01-02")).toBe("cancelado");
  });
});

describe("saldo de conta", () => {
  it("saldo inicial + entradas pagas - saídas pagas; pendente e estornado não contam", () => {
    const entries = [
      { account_id: "a", kind: "entrada", status: "pago", paid_amount: 100 },
      { account_id: "a", kind: "saida", status: "pago", paid_amount: 30 },
      { account_id: "a", kind: "entrada", status: "pendente", paid_amount: 0 },
      { account_id: "a", kind: "entrada", status: "estornado", paid_amount: 50 },
      { account_id: "b", kind: "entrada", status: "pago", paid_amount: 999 },
    ];
    expect(accountBalanceCents({ initial_balance: 10 }, entries, "a", toCents)).toBe(1000 + 10000 - 3000);
  });
});

import { addDaysISO, creditSummary, daysOverdue, maskImei } from "./finance";
import { toCents as centsOf } from "./money";

describe("crediário: detalhes do contrato", () => {
  it("mascara o IMEI como 3582•••1110", () => {
    expect(maskImei("358241234561110")).toBe("3582•••1110");
    expect(maskImei("35-824123-456111-0")).toBe("3582•••1110");
    expect(maskImei(null)).toBeNull();
    expect(maskImei("1234")).toBe("•••1234");
  });
  it("conta dias de atraso e soma dias", () => {
    expect(daysOverdue("2026-11-20", "2026-11-28")).toBe(8);
    expect(daysOverdue("2026-12-01", "2026-11-28")).toBe(0);
    expect(daysOverdue("2026-02-28", "2026-03-01")).toBe(1);
    expect(addDaysISO("2026-11-28", 7)).toBe("2026-12-05");
  });
  const inst = (number: number, due_date: string, amount: string, paid_amount: string, status: string) => ({ number, due_date, amount, paid_amount, status });
  it("resume pago, saldo, vencido e próximo vencimento sem misturar com o aparelho", () => {
    const s = creditSummary({ status: "ativo", principal: "3000.00" }, [
      inst(1, "2026-10-10", "1000.00", "1000.00", "pago"),
      inst(2, "2026-11-10", "1000.00", "400.00", "parcial"),
      inst(3, "2026-12-10", "1000.00", "0", "aberto"),
    ], "2026-11-28", centsOf);
    expect(s).toMatchObject({ financedCents: 300000, paidCents: 140000, remainingCents: 160000, overdueCents: 60000, overdueCount: 1, paidCount: 1, maxDaysLate: 18, status: "em_atraso" });
    expect(s.nextDue).toEqual({ number: 2, dueDate: "2026-11-10", openCents: 60000 });
  });
  it("contrato quitado ou cancelado mantém a situação do contrato e ignora parcelas canceladas", () => {
    expect(creditSummary({ status: "quitado", principal: "100" }, [inst(1, "2026-01-01", "100", "100", "pago")], "2026-11-28", centsOf).status).toBe("quitado");
    const c = creditSummary({ status: "cancelado", principal: "100" }, [inst(1, "2026-01-01", "100", "0", "cancelado")], "2026-11-28", centsOf);
    expect(c).toMatchObject({ status: "cancelado", remainingCents: 0, overdueCount: 0 });
  });
  it("sem parcela vencida fica em dia", () => {
    expect(creditSummary({ status: "ativo", principal: "100" }, [inst(1, "2026-12-01", "100", "0", "aberto")], "2026-11-28", centsOf).status).toBe("em_dia");
  });
});
