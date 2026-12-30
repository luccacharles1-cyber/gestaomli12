/**
 * Área do estoque de acessórios. Vem do "Tipo" do Mercado Phone, gravado em `accessories.category`
 * (ex.: "Acessorios", "CARREGADOR", "FONE"); aqui só vira um nome legível, sem mudar o que está gravado.
 */
export const NO_AREA = "Sem área";

/** Áreas oferecidas no cadastro: [valor gravado, nome na tela]. */
export const STOCK_AREAS: Array<[string, string]> = [
  ["Acessorios", "Acessórios"],
  ["CARREGADOR", "Carregadores"],
  ["FONE", "Fones"],
];

const key = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toUpperCase().replace(/(ES|S)$/, "");
const LABELS = new Map(STOCK_AREAS.map(([value, label]) => [key(value), label]));

export function stockArea(category: string | null | undefined): string {
  const text = category?.trim();
  return text ? (LABELS.get(key(text)) ?? text) : NO_AREA;
}

export type AreaGroup<T> = { area: string; units: number; items: T[] };

/** Agrupa por área com o total de unidades. As conhecidas vêm primeiro; "Sem área", por último. */
export function groupByArea<T extends { category: string | null; quantity: number }>(items: T[]): AreaGroup<T>[] {
  const groups = new Map<string, AreaGroup<T>>();
  for (const item of items) {
    const area = stockArea(item.category);
    const group = groups.get(area) ?? { area, units: 0, items: [] };
    group.units += item.quantity;
    group.items.push(item);
    groups.set(area, group);
  }
  const order = (area: string) => {
    if (area === NO_AREA) return 1000;
    const i = STOCK_AREAS.findIndex(([, label]) => label === area);
    return i < 0 ? 999 : i;
  };
  return [...groups.values()].sort((a, b) => order(a.area) - order(b.area) || a.area.localeCompare(b.area, "pt-BR"));
}
