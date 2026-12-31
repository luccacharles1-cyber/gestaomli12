/** Visualização da tabela de Estoque: tamanho das fotos, colunas, ordenação e textos das células. */
import { daysInStock, STATUS_LABEL, STATUS_ORDER, type Device } from "./devices";
import { toCents } from "./money";

export const PHOTO_SIZES = [["Pequeno", 48], ["Médio", 96], ["Grande", 160]] as const;
export const PHOTO_MIN = 48;
export const PHOTO_MAX = 320;
/** Espaço da célula em volta da foto: a coluna é sempre a foto + isto, então as duas crescem juntas. */
export const PHOTO_PADDING = 24;
export const photoColumn = (photo: number) => photo + PHOTO_PADDING;

export const STOCK_COLUMNS = [
  { key: "code", label: "Cód.", width: 110 },
  { key: "imei", label: "IMEI", width: 160 },
  { key: "price", label: "Valor venda", width: 120 },
  { key: "cost", label: "Valor custo", width: 140 },
  { key: "quantity", label: "Quantidade", width: 100 },
  { key: "entry", label: "Data entrada", width: 120 },
  { key: "days", label: "Dias em estoque", width: 140 },
  { key: "status", label: "Disponibilidade", width: 180 },
] as const;
export type StockColumn = (typeof STOCK_COLUMNS)[number]["key"];

export type StockView = { photo: number; hidden: StockColumn[] };
export const DEFAULT_VIEW: StockView = { photo: 96, hidden: [] };
export const clampPhoto = (px: number) => Math.round(Math.min(PHOTO_MAX, Math.max(PHOTO_MIN, px)));

/** Preferência por usuário e loja. */
export const stockViewKey = (userId: string, storeId: string) => `mli-estoque-visual:${userId}:${storeId}`;
export function parseStockView(raw: string | null): StockView {
  try {
    const v = JSON.parse(raw ?? "null") as { photo?: unknown; hidden?: unknown } | null;
    return {
      photo: typeof v?.photo === "number" && Number.isFinite(v.photo) ? clampPhoto(v.photo) : DEFAULT_VIEW.photo,
      hidden: Array.isArray(v?.hidden) ? STOCK_COLUMNS.map((c) => c.key).filter((k) => (v.hidden as unknown[]).includes(k)) : [],
    };
  } catch {
    return DEFAULT_VIEW;
  }
}

export type StockRow = Device & { cost: number | null };
/** Código interno da loja; sem ele, o Id do Mercado Phone de onde o aparelho veio. */
export const stockCode = (d: Pick<Device, "internal_code" | "external_ref">) => d.internal_code || d.external_ref?.replace(/^mp:/, "") || "";
export const entryDay = (d: Pick<Device, "acquired_at" | "created_at">) => d.acquired_at ?? new Date(d.created_at).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
export const stockDetail = (d: Device) =>
  [d.category, d.condition === "novo" ? "Novo" : "Seminovo", d.color, d.serial_number && `Série ${d.serial_number}`, d.battery_health != null && `Bateria ${d.battery_health}%`, d.brand].filter(Boolean).join(" · ");

export type StockSort = { key: StockColumn | "description"; dir: 1 | -1 } | null;
/** Clique no cabeçalho: crescente, decrescente e de volta à ordem de cadastro. */
export const nextSort = (s: StockSort, key: NonNullable<StockSort>["key"]): StockSort => (s?.key !== key ? { key, dir: 1 } : s.dir === 1 ? { key, dir: -1 } : null);
export function sortStock<T extends StockRow>(rows: T[], sort: StockSort): T[] {
  if (!sort) return rows;
  const value = (d: T): string | number | null => {
    switch (sort.key) {
      case "code": return stockCode(d) || null;
      case "description": return `${d.model} ${d.storage ?? ""}`;
      case "imei": return d.imei1;
      case "price": return d.sale_price == null ? null : toCents(d.sale_price);
      case "cost": return d.cost == null ? null : toCents(d.cost);
      case "quantity": return 1;
      case "entry": return entryDay(d);
      case "days": return daysInStock(d.acquired_at, d.created_at);
      case "status": return STATUS_ORDER.indexOf(d.status);
    }
  };
  // Sem valor (preço ou custo pendente) fica sempre no fim.
  return [...rows].sort((a, b) => {
    const x = value(a), y = value(b);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    return sort.dir * (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "pt-BR", { numeric: true }));
  });
}

/** Planilha com as linhas filtradas; o custo só entra para quem pode ver custos. */
export function stockTable(rows: StockRow[], withCost: boolean): Array<Array<string | number>> {
  return [
    ["Cód.", "Descrição", "Detalhes", "IMEI", "Valor venda", ...(withCost ? ["Valor custo"] : []), "Quantidade", "Data entrada", "Dias em estoque", "Disponibilidade"],
    ...rows.map((d) => [
      stockCode(d), [d.model, d.storage].filter(Boolean).join(" "), stockDetail(d), d.imei1 ?? "",
      d.sale_price == null ? "" : toCents(d.sale_price) / 100, ...(withCost ? [d.cost == null ? "" : toCents(d.cost) / 100] : []),
      1, entryDay(d).split("-").reverse().join("/"), daysInStock(d.acquired_at, d.created_at), STATUS_LABEL[d.status],
    ]),
  ];
}
