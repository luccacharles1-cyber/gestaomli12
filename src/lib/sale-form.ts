/** Regras puras do formulário de nova venda (valores em centavos). */

export const DELIVERY_OPTIONS = ["Retirada", "Motoboy", "Correios", "Uber"];
const DEFAULT_SALE_TYPES = ["Cliente recorrente", "Indicação de um cliente", "Instagram", "Tráfego pago", "Google"];
const DEFAULT_CHANNELS = ["Loja", "WhatsApp", "Instagram"];

/** Opções já usadas pela loja, sem repetir por maiúsculas/minúsculas; loja sem histórico recebe a lista padrão. */
export function usedOptions(values: Array<string | null | undefined>, fallback: string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of values) {
    const v = raw?.trim().replace(/\s+/g, " ");
    if (v && !seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
  }
  return (seen.size ? [...seen.values()] : [...fallback]).sort((a, b) => a.localeCompare(b, "pt-BR", { sensitivity: "base" }));
}
export const saleTypeOptions = (values: Array<string | null | undefined>) => usedOptions(values, DEFAULT_SALE_TYPES);
export const channelOptions = (values: Array<string | null | undefined>) => usedOptions(values, DEFAULT_CHANNELS);

/** Reparte o desconto total entre as linhas, proporcional ao valor de cada uma; a soma é sempre exata. */
export function distributeDiscount(lineCents: number[], discountCents: number): number[] {
  const total = lineCents.reduce((a, b) => a + b, 0);
  if (total <= 0 || discountCents <= 0) return lineCents.map(() => 0);
  const target = Math.min(discountCents, total);
  const out = lineCents.map((c) => Math.floor((c * target) / total));
  let rest = target - out.reduce((a, b) => a + b, 0);
  for (let i = 0; rest > 0; i = (i + 1) % out.length) {
    if (out[i]! < lineCents[i]!) { out[i]! += 1; rest -= 1; }
  }
  return out;
}

/** "10" ou "7,5" (%) aplicado sobre um valor em centavos; null quando não é um percentual de 0 a 100. */
export function percentOf(input: string, baseCents: number): number | null {
  const s = input.replace("%", "").trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const pct = Number(s);
  return pct > 100 ? null : Math.round((baseCents * pct) / 100);
}

/** Observação interna + detalhes digitados em cada pagamento (o recibo não mostra nada disso). */
export function internalNote(note: string, payments: Array<{ label: string; details: string }>): string {
  const lines = payments.filter((p) => p.details.trim()).map((p) => `Pagamento ${p.label}: ${p.details.trim()}`);
  return [note.trim(), ...lines].filter(Boolean).join("\n");
}
