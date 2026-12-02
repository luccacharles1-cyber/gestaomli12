import type { Database } from "@/integrations/supabase/types";

export type FinancialEntry = Database["public"]["Tables"]["financial_entries"]["Row"];
export type FinancialAccount = Database["public"]["Tables"]["financial_accounts"]["Row"];
export type FinancialCategory = Database["public"]["Tables"]["financial_categories"]["Row"];
export type CreditContract = Database["public"]["Tables"]["credit_contracts"]["Row"];
export type CreditInstallment = Database["public"]["Tables"]["credit_installments"]["Row"];
export type Contract = Database["public"]["Tables"]["contracts"]["Row"];
export type ContractTemplate = Database["public"]["Tables"]["contract_templates"]["Row"];

export const ACCOUNT_TYPE_LABEL: Record<string, string> = { caixa: "Caixa", banco: "Banco", outra: "Outra conta" };
export const ENTRY_STATUS_LABEL: Record<string, string> = { pendente: "Pendente", parcial: "Parcial", pago: "Pago", cancelado: "Cancelado", estornado: "Estornado" };
export const CONTRACT_STATUS_LABEL: Record<string, string> = { ativo: "Ativo", quitado: "Quitado", renegociado: "Renegociado", cancelado: "Cancelado" };
export const INSTALLMENT_STATUS_LABEL: Record<string, string> = { aberto: "Em aberto", parcial: "Parcialmente paga", pago: "Paga", vencido: "Vencida", cancelado: "Cancelada" };
export const CONTRACT_TYPE_LABEL: Record<string, string> = {
  venda_prazo: "Contrato de venda a prazo",
  compra_pf: "Recibo/termo de compra de pessoa física",
  entrada_usado: "Recibo/termo de entrada de usado em upgrade",
  recebimento_parcela: "Comprovante de recebimento de parcela",
};
export const DOC_STATUS_LABEL: Record<string, string> = {
  modelo_pendente: "Modelo pendente de configuração",
  gerado: "Documento gerado",
  aguardando_assinatura: "Aguardando assinatura",
  assinado_anexado: "Arquivo assinado anexado",
  verificado: "Assinaturas verificadas",
};

/** Adds months to an ISO date, clamping the day to the last day of the target month (31/01 + 1 mês → 28/02). */
export function addMonthsClamped(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

export type ScheduleItem = { number: number; dueDate: string; amountCents: number };

/**
 * No-interest installment schedule in integer cents: equal installments with the
 * cent remainder on the last one. The sum always equals the financed principal.
 * Example: 2400.00 in 6x → 6 × 400.00. Example: 1000.00 in 3x → 333.33, 333.33, 333.34.
 */
export function buildSchedule(principalCents: number, count: number, firstDue: string): ScheduleItem[] {
  if (count < 1 || principalCents <= 0) return [];
  const base = Math.floor(principalCents / count);
  const last = principalCents - base * (count - 1);
  return Array.from({ length: count }, (_, i) => ({
    number: i + 1,
    dueDate: addMonthsClamped(firstDue, i),
    amountCents: i === count - 1 ? last : base,
  }));
}

/** Effective installment status: "vencido" is computed from the due date, never stored. */
export function installmentStatus(
  inst: { status: string; due_date: string },
  today: string,
): string {
  if (inst.status === "cancelado" || inst.status === "pago") return inst.status;
  if (inst.due_date < today) return "vencido";
  return inst.status;
}

/** Account balance in cents: initial balance + paid entries - paid exits. Pending/reversed/cancelled never count. */
export function accountBalanceCents(
  account: { initial_balance: number | string },
  entries: Array<{ account_id: string | null; kind: string; status: string; paid_amount: number | string }>,
  accountId: string,
  toCents: (v: number | string | null) => number,
): number {
  let bal = toCents(account.initial_balance);
  for (const e of entries) {
    if (e.account_id !== accountId || e.status !== "pago") continue;
    bal += e.kind === "entrada" ? toCents(e.paid_amount) : -toCents(e.paid_amount);
  }
  return bal;
}

/** IMEI mascarado para exibição (4 primeiros + 4 últimos): 358241234561110 → "3582•••1110". */
export function maskImei(imei: string | null | undefined): string | null {
  const d = (imei ?? "").replace(/\D/g, "");
  if (!d) return null;
  if (d.length <= 8) return `•••${d.slice(-4)}`;
  return `${d.slice(0, 4)}•••${d.slice(-4)}`;
}

/** Dias corridos entre o vencimento e hoje (0 quando ainda não venceu). Datas ISO (AAAA-MM-DD). */
export function daysOverdue(dueDate: string, today: string): number {
  const ms = Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10)) - Date.UTC(+dueDate.slice(0, 4), +dueDate.slice(5, 7) - 1, +dueDate.slice(8, 10));
  return Math.max(0, Math.round(ms / 86_400_000));
}

/** Situação financeira do contrato. É só financeira: não diz nada sobre o aparelho. */
export type CreditFinancialStatus = "em_dia" | "em_atraso" | "quitado" | "cancelado" | "renegociado";
export const CREDIT_FINANCIAL_LABEL: Record<CreditFinancialStatus, string> = {
  em_dia: "Em dia", em_atraso: "Em atraso", quitado: "Quitado", cancelado: "Cancelado", renegociado: "Renegociado",
};

export type CreditSummary = {
  financedCents: number; paidCents: number; remainingCents: number; overdueCents: number;
  overdueCount: number; paidCount: number; maxDaysLate: number;
  nextDue: { number: number; dueDate: string; openCents: number } | null;
  status: CreditFinancialStatus;
};

/**
 * Resumo do contrato a partir das parcelas (centavos inteiros). "Vencida" é calculada pela data,
 * como em installmentStatus; parcelas canceladas não entram no saldo.
 */
export function creditSummary(
  contract: { status: string; principal: number | string },
  installments: Array<{ number: number; due_date: string; amount: number | string; paid_amount: number | string; status: string }>,
  today: string,
  cents: (v: number | string | null) => number,
): CreditSummary {
  let paid = 0, remaining = 0, overdue = 0, overdueCount = 0, paidCount = 0, maxDaysLate = 0;
  let next: CreditSummary["nextDue"] = null;
  for (const i of [...installments].sort((a, b) => a.due_date.localeCompare(b.due_date) || a.number - b.number)) {
    paid += cents(i.paid_amount);
    if (i.status === "pago") { paidCount++; continue; }
    if (i.status === "cancelado") continue;
    const open = cents(i.amount) - cents(i.paid_amount);
    remaining += open;
    if (installmentStatus(i, today) === "vencido") {
      overdue += open; overdueCount++; maxDaysLate = Math.max(maxDaysLate, daysOverdue(i.due_date, today));
    }
    if (!next) next = { number: i.number, dueDate: i.due_date, openCents: open };
  }
  const status: CreditFinancialStatus =
    contract.status === "quitado" ? "quitado" : contract.status === "cancelado" ? "cancelado" : contract.status === "renegociado" ? "renegociado"
    : overdueCount > 0 ? "em_atraso" : "em_dia";
  return { financedCents: cents(contract.principal), paidCents: paid, remainingCents: remaining, overdueCents: overdue, overdueCount, paidCount, maxDaysLate, nextDue: next, status };
}

/** Data ISO somando dias (para "vencendo nos próximos N dias"). */
export function addDaysISO(iso: string, days: number): string {
  const d = new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) + days));
  return d.toISOString().slice(0, 10);
}

export type PendingInstallment = {
  id: string; contractId: string; number: number; dueDate: string;
  amountCents: number; paidCents: number; balanceCents: number; overdue: boolean;
};

/**
 * Parcelas pendentes do crediário: só contratos ativos e parcelas em aberto/parcial com saldo.
 * A parcial conta como uma pendência e entra só com o que falta; pagas e canceladas ficam fora.
 */
export function pendingInstallments(
  contracts: Array<{ id: string; status: string }>,
  installments: Array<{ id: string; contract_id: string; number: number; due_date: string; amount: number | string; paid_amount: number | string; status: string }>,
  today: string,
  cents: (v: number | string | null) => number,
) {
  const active = new Set(contracts.filter((c) => c.status === "ativo").map((c) => c.id));
  const items: PendingInstallment[] = installments
    .filter((i) => active.has(i.contract_id) && (i.status === "aberto" || i.status === "parcial"))
    .map((i) => {
      const amountCents = cents(i.amount), paidCents = cents(i.paid_amount);
      return { id: i.id, contractId: i.contract_id, number: i.number, dueDate: i.due_date, amountCents, paidCents, balanceCents: amountCents - paidCents, overdue: i.due_date < today };
    })
    .filter((i) => i.balanceCents > 0)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.number - b.number);
  const overdue = items.filter((i) => i.overdue);
  return {
    items,
    count: items.length,
    overdueCount: overdue.length,
    upcomingCount: items.length - overdue.length,
    balanceCents: items.reduce((a, i) => a + i.balanceCents, 0),
    overdueCents: overdue.reduce((a, i) => a + i.balanceCents, 0),
  };
}
