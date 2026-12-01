import { describe, expect, it } from "vitest";
import { reservationSummary, validateReservationPayment } from "./reservations";

describe("reserva com pagamentos", () => {
  it("R$ 5.000 com sinal de R$ 500 no Pix e R$ 1.000 no cartão: pago 1.500, falta 3.500", () => {
    const s = reservationSummary("5000.00", [
      { amount: "500.00", status: "valido" },
      { amount: "1000.00", status: "valido" },
    ]);
    expect(s).toEqual({
      totalCents: 500000,
      paidCents: 150000,
      balanceCents: 350000,
      status: "parcial",
    });
  });

  it("ignora pagamentos estornados e marca a situação", () => {
    expect(reservationSummary(3000, [{ amount: 300, status: "estornado" }]).status).toBe(
      "sem_pagamento",
    );
    expect(reservationSummary(3000, [{ amount: 3000, status: "valido" }])).toMatchObject({
      status: "quitado",
      balanceCents: 0,
    });
  });

  it("bloqueia zero, negativo e valor acima do saldo", () => {
    expect(validateReservationPayment(0, 350000)).toBeTruthy();
    expect(validateReservationPayment(-1, 350000)).toBeTruthy();
    expect(validateReservationPayment(null, 350000)).toBeTruthy();
    expect(validateReservationPayment(350001, 350000)).toBeTruthy();
    expect(validateReservationPayment(350000, 350000)).toBeNull();
  });
});
