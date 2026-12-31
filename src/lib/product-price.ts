/** Contas do quadro "Preço e margem" (editar aparelho e produto), sempre em centavos. */

/** Mark-up sobre o custo, em %. Sem custo não há mark-up. */
export const markupPct = (costCents: number, saleCents: number): number | null =>
  costCents > 0 ? ((saleCents - costCents) / costCents) * 100 : null;

/** Lucro sobre a venda, em %. */
export const marginPct = (costCents: number, saleCents: number): number | null =>
  saleCents > 0 ? ((saleCents - costCents) / saleCents) * 100 : null;

export const saleFromMarkup = (costCents: number, pct: number): number => Math.max(0, Math.round(costCents * (1 + pct / 100)));

export const pctText = (pct: number | null): string =>
  pct == null ? "" : pct.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "24,32", "24.32" ou "-5" → número; texto inválido → null. */
export function parsePct(text: string): number | null {
  const s = text.replace(/[%\s]/g, "").replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
}
