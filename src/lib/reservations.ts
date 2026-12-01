import { toCents } from "./money";
import type { PaymentMethod } from "./sales";

/** Reserva de iPhone: situação do pagamento (campo separado do status da reserva). */
export type ReservationPaymentStatus = "sem_pagamento" | "parcial" | "quitado";
export type ReservationStatus = "ativa" | "convertida" | "cancelada";

export const RESERVATION_PAYMENT_LABEL: Record<ReservationPaymentStatus, string> = {
  sem_pagamento: "Sem pagamento",
  parcial: "Pago parcialmente",
  quitado: "Quitado",
};
export const RESERVATION_STATUS_LABEL: Record<ReservationStatus, string> = {
  ativa: "Ativa",
  convertida: "Virou venda",
  cancelada: "Cancelada",
};
export const REVERSAL_KIND_LABEL: Record<string, string> = {
  correcao: "Correção de registro (o dinheiro não entrou)",
  devolucao: "Devolução ao cliente (o dinheiro foi devolvido)",
};

export const PAY_BADGE: Record<ReservationPaymentStatus, string> = {
  sem_pagamento: "bg-muted text-muted-foreground",
  parcial: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  quitado: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300",
};

/** Formas aceitas em pagamento de reserva: as do PDV, menos crediário. */
export const RESERVATION_METHODS: PaymentMethod[] = [
  "pix",
  "dinheiro",
  "cartao_credito",
  "cartao_debito",
  "outro",
];

export type ReservationPaymentLike = { amount: string | number; status: string };

/** Total pago (só pagamentos válidos), saldo e situação, em centavos. */
export function reservationSummary(total: string | number, payments: ReservationPaymentLike[]) {
  const totalCents = toCents(total);
  const paidCents = payments
    .filter((p) => p.status === "valido")
    .reduce((s, p) => s + toCents(p.amount), 0);
  const balanceCents = Math.max(0, totalCents - paidCents);
  const status: ReservationPaymentStatus =
    paidCents <= 0 ? "sem_pagamento" : paidCents >= totalCents ? "quitado" : "parcial";
  return { totalCents, paidCents, balanceCents, status };
}

/** Validação no navegador (o servidor confere de novo): maior que zero e no máximo o saldo. */
export function validateReservationPayment(
  amountCents: number | null,
  balanceCents: number,
): string | null {
  if (amountCents == null || amountCents <= 0) return "Informe um valor maior que zero.";
  if (amountCents > balanceCents) return "O valor é maior que o saldo restante da reserva.";
  return null;
}
