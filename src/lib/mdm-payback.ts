// Calculadora de payback do MDM — regras puras, em centavos inteiros. Só simula: não grava venda, parcela nem caixa.
import { buildSchedule } from "@/lib/finance";
import { toCents } from "@/lib/money";
import type { MdmContract } from "@/lib/mdm-dashboard";

export const MAX_INSTALLMENTS = 24;

export type PaybackInput = {
  costCents: number | null;
  /** Entrada, em % do preço à vista. */
  downPct: number | null;
  /** Juros simples ao mês, em % sobre o valor financiado. */
  ratePct: number | null;
  installments: number | null;
  /** Em quantas parcelas o custo deve voltar (0 = já na entrada). */
  recoverIn: number | null;
};
export type PaybackRow = { label: string; cents: number; accumulated: number; missing: number };
export type PaybackResult = {
  costCents: number; totalCents: number; profitCents: number; downCents: number; installments: number; installmentCents: number;
  /** Lucro sobre o custo e margem sobre o total, em %. */
  markupPct: number; marginPct: number;
  /** 0 = na entrada; n = na parcela n; null = o custo não volta. */
  recoveredAt: number | null;
  rows: PaybackRow[];
};

/** "3", "3,5" ou "3.5" → número; vazio ou inválido → null. */
export function parseDecimal(s: string): number | null {
  const t = s.trim().replace(",", ".");
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
}
export const formatPct = (n: number) => `${n.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;

/** Resultado a partir do que o cliente paga de fato (entrada + parcelas). */
export function payback(costCents: number, downCents: number, parts: number[]): PaybackResult {
  let acc = 0;
  const rows = [downCents, ...parts].map((cents, i) => {
    acc += cents;
    const label = i === 0 ? "Entrada" : `Parcela ${String(i).padStart(2, "0")}/${String(parts.length).padStart(2, "0")}`;
    return { label, cents, accumulated: acc, missing: Math.max(0, costCents - acc) };
  });
  const at = rows.findIndex((r) => r.missing === 0);
  const profitCents = acc - costCents;
  return {
    costCents, totalCents: acc, profitCents, downCents, installments: parts.length, installmentCents: parts[0] ?? 0,
    markupPct: costCents > 0 ? (profitCents / costCents) * 100 : 0,
    marginPct: acc > 0 ? (profitCents / acc) * 100 : 0,
    recoveredAt: at < 0 ? null : at,
    rows,
  };
}

/** Arredonda para cima no centavo, sem subir por causa de resíduo de ponto flutuante. */
const up = (n: number) => Math.ceil(n - 1e-6);

/** Preço para recuperar o custo com a entrada + as primeiras parcelas.
 *  parcela = financiado × (1/n + juros). Entrada e parcela sobem para o centavo inteiro: as parcelas saem iguais e o custo volta no prazo. */
export function simulatePayback(i: PaybackInput): { error: string } | { result: PaybackResult; financedCents: number } {
  const { costCents, downPct, ratePct, installments: n, recoverIn } = i;
  if (!costCents) return { error: "Informe o custo do aparelho." };
  if (downPct == null || downPct >= 100) return { error: "A entrada deve ficar entre 0% e 99%." };
  if (ratePct == null || ratePct > 100) return { error: "Os juros devem ficar entre 0% e 100% ao mês." };
  if (n == null || !Number.isInteger(n) || n < 1 || n > MAX_INSTALLMENTS) return { error: `A quantidade de parcelas deve ficar entre 1 e ${MAX_INSTALLMENTS}.` };
  if (recoverIn == null || !Number.isInteger(recoverIn) || recoverIn > n) return { error: `Escolha recuperar o custo entre 0 e ${n} parcela(s).` };
  if (downPct === 0 && recoverIn === 0) return { error: "Sem entrada, o custo só volta com as parcelas. Aumente a entrada ou as parcelas para recuperar." };
  const down = downPct / 100;
  const factor = 1 / n + ratePct / 100;
  const cash = costCents / (down + (1 - down) * factor * recoverIn);
  const financed = cash * (1 - down);
  return {
    result: payback(costCents, up(cash * down), Array.from({ length: n }, () => up(financed * factor))),
    financedCents: Math.round(financed),
  };
}

/** Parcelas combinadas num contrato do MDM; null quando faltam valores (ou é locação). */
export function contractPayments(c: Pick<MdmContract, "modality" | "amount" | "down_payment" | "installments" | "installment_value">): { downCents: number; parts: number[] } | null {
  const n = c.installments ?? 0;
  if (c.modality === "locacao" || n < 1) return null;
  const downCents = toCents(c.down_payment);
  if (c.installment_value != null) return { downCents, parts: Array.from({ length: n }, () => toCents(c.installment_value)) };
  const rest = toCents(c.amount) - downCents;
  if (c.amount == null || rest <= 0) return null;
  // Mesma divisão do crediário: a diferença de centavos fica na última.
  return { downCents, parts: buildSchedule(rest, n, "2026-01-01").map((s) => s.amountCents) };
}
