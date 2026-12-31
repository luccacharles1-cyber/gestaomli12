/** Período da lista de Vendas (datas AAAA-MM-DD, sem fuso: contas em UTC). */
export type Period = { from: string; to: string };
export const NO_PERIOD: Period = { from: "", to: "" };

const at = (day: string) => new Date(`${day}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (day: string, n: number) => { const d = at(day); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const monthOf = (day: string, shift = 0): Period => {
  const d = at(day), y = d.getUTCFullYear(), m = d.getUTCMonth() + shift;
  return { from: iso(new Date(Date.UTC(y, m, 1))), to: iso(new Date(Date.UTC(y, m + 1, 0))) };
};
export type Preset = "hoje" | "semana" | "mes";
/** Semana de segunda a domingo, como no Mercado Phone. */
export function presetPeriod(preset: Preset, today: string): Period {
  if (preset === "hoje") return { from: today, to: today };
  if (preset === "mes") return monthOf(today);
  const from = addDays(today, -((at(today).getUTCDay() + 6) % 7));
  return { from, to: addDays(from, 6) };
}
export const samePeriod = (a: Period, b: Period) => a.from === b.from && a.to === b.to;
/** Setas ‹ ›: mês cheio anda um mês; outro período anda o próprio tamanho. */
export function shiftPeriod(p: Period, dir: 1 | -1): Period {
  if (!p.from || !p.to) return p;
  if (samePeriod(p, monthOf(p.from))) return monthOf(p.from, dir);
  const days = Math.round((at(p.to).getTime() - at(p.from).getTime()) / 86_400_000) + 1;
  return { from: addDays(p.from, dir * days), to: addDays(p.to, dir * days) };
}
const br = (day: string) => day.split("-").reverse().join("/");
export const periodLabel = (p: Period) => (!p.from ? "Todo o período" : p.from === p.to || !p.to ? br(p.from) : `${br(p.from)} – ${br(p.to)}`);

/** Páginas à mostra: até `max` números em volta da atual. */
export function pageWindow(page: number, pages: number, max = 10): number[] {
  const first = Math.max(1, Math.min(page - Math.floor(max / 2), pages - max + 1));
  return Array.from({ length: Math.min(max, pages) }, (_, i) => first + i);
}
