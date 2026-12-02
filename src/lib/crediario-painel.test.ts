import { describe, expect, it } from "vitest";
import { pendingInstallments } from "./finance";
import { isParkedInStock, matchesFilter, parkedStockValue } from "./credit-devices";
import { toCents } from "./money";

const today = "2026-12-02";
const base = { mdm_state: "nao_configurado", mdm_source: null, mdm_confirmed_at: null };

describe("Crediário: valor parado em estoque", () => {
  const liberado = { ...base, device_id: "d1", op_status: "liberado", devices: { status: "disponivel" }, credit_contracts: null };
  it("aparelho de R$ 1.500 liberado e disponível entra no indicador", () => {
    expect(parkedStockValue([liberado], new Map([["d1", "1500.00"]]), toCents)).toEqual({ count: 1, withoutCost: 0, totalCents: 150000 });
    expect(matchesFilter(liberado, "estoque")).toBe(true);
  });
  it("depois da venda no crediário (vendido + contrato ativo) sai do indicador", () => {
    const vendido = { ...liberado, op_status: "vendido", devices: { status: "vendido" }, credit_contracts: { status: "ativo" } };
    expect(parkedStockValue([vendido], new Map([["d1", "1500.00"]]), toCents)).toEqual({ count: 0, withoutCost: 0, totalCents: 0 });
  });
  it("fora: contrato ativo, aparelho fora do estoque, encerrado; sem custo é contado à parte", () => {
    expect(isParkedInStock({ ...liberado, credit_contracts: { status: "ativo" } })).toBe(false);
    expect(isParkedInStock({ ...liberado, devices: { status: "reservado" } })).toBe(false);
    expect(isParkedInStock({ ...liberado, op_status: "encerrado" })).toBe(false);
    expect(isParkedInStock({ ...liberado, op_status: "em_analise", credit_contracts: { status: "cancelado" } })).toBe(true);
    expect(parkedStockValue([liberado, { ...liberado, device_id: "d2" }], new Map([["d1", "1500.00"]]), toCents)).toEqual({ count: 1, withoutCost: 1, totalCents: 150000 });
  });
});

describe("Crediário: parcelas pendentes e saldo", () => {
  const contracts = [{ id: "c1", status: "ativo" }, { id: "c2", status: "cancelado" }];
  const inst = (o: Partial<{ id: string; contract_id: string; number: number; due_date: string; amount: string; paid_amount: string; status: string }>) =>
    ({ id: "i", contract_id: "c1", number: 1, due_date: "2026-11-20", amount: "500.00", paid_amount: "0", status: "aberto", ...o });
  it("vencida de R$ 500 com R$ 200 pagos + a vencer de R$ 500 → 2 pendentes, R$ 800 a receber, R$ 300 vencido", () => {
    const r = pendingInstallments(contracts, [
      inst({ id: "a", number: 1, due_date: "2026-11-20", paid_amount: "200.00", status: "parcial" }),
      inst({ id: "b", number: 2, due_date: "2026-12-20" }),
      inst({ id: "c", number: 3, status: "pago", paid_amount: "500.00" }),
      inst({ id: "d", number: 4, status: "cancelado" }),
      inst({ id: "e", contract_id: "c2", number: 1 }),
    ], today, toCents);
    expect(r).toMatchObject({ count: 2, overdueCount: 1, upcomingCount: 1, balanceCents: 80000, overdueCents: 30000 });
    expect(r.items.map((i) => [i.number, i.amountCents, i.paidCents, i.balanceCents])).toEqual([[1, 50000, 20000, 30000], [2, 50000, 0, 50000]]);
  });
});
