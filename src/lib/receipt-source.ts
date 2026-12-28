import { toCents } from "./money";
import type { ReceiptData } from "./sale-receipt";
import type { ReceiptClient, ReceiptDoc, ReceiptItem, ReceiptPayment } from "./receipt-document";

type N = string | null | undefined;
export type DeviceInfo = {
  imei1: N;
  imei2?: N;
  storage: N;
  color: N;
  serial_number: N;
  internal_code: N;
  battery_health: number | null;
  brand: N;
  condition: N;
};
export type ClientInfo = { name: string; document: N; whatsapp: N; email: N; address: N } | null;
export type HistoricalSale = {
  id: string;
  source_sale_id: N;
  sold_on: string;
  seller_name: N;
  client_name: string;
  client_id: N;
  discount: number | string;
  payment_method: N;
  historical_sale_items: Array<{
    position: number;
    kind: string;
    description: string;
    imei: N;
    condition: N;
    battery_health: number | null;
    product_type: N;
    quantity: number;
    unit_price: number | string;
  }>;
};

const digits = (v: N) => (v ?? "").replace(/\D/g, "");
export function formatCpfCnpj(v: N): string {
  const d = digits(v);
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5");
  return v ?? "";
}
export function formatPhone(v: N): string {
  const all = digits(v),
    d = all.length > 11 && all.startsWith("55") ? all.slice(2) : all;
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return v ?? "";
}
/** Videogame, acessório e afins não levam termo de garantia no Mercado Phone. */
const looksLikePhone = (name: string, imei: N) =>
  !!digits(imei) ||
  /\b(iphone|celular|smartphone|galaxy|redmi|xiaomi|poco|motorola|moto g)\b/i.test(name);

const client = (name: string, c: ClientInfo): ReceiptClient => ({
  name: c?.name ?? name,
  phone: formatPhone(c?.whatsapp),
  document: formatCpfCnpj(c?.document),
  email: c?.email ?? "",
  address: c?.address ?? "",
  cep: "",
  city: "",
  state: "",
});
const spread = (items: ReceiptItem[], discount: number) => {
  // O desconto é da venda; no recibo ele entra no item de maior valor.
  if (discount > 0 && items.length)
    items.reduce((a, b) =>
      b.unitCents * b.quantity > a.unitCents * a.quantity ? b : a,
    ).discountCents = discount;
  return items;
};
export const mercadoPhoneNumber = (id: string) => `MP${id.padStart(11, "0")}`;

export function fromHistorical(
  s: HistoricalSale,
  c: ClientInfo,
  devices: DeviceInfo[],
): ReceiptDoc {
  const items = [...s.historical_sale_items]
    .sort((a, b) => a.position - b.position)
    .map((i): ReceiptItem => {
      const d = i.imei ? devices.find((v) => digits(v.imei1) === digits(i.imei)) : undefined;
      const isPhone = i.kind === "aparelho" && looksLikePhone(i.description, i.imei);
      return {
        code: d?.internal_code ?? "",
        type: isPhone ? "Celular" : (i.product_type ?? ""),
        name: i.description,
        imei: i.imei ?? "",
        condition: i.condition ?? d?.condition ?? "",
        storage: d?.storage ?? "",
        color: d?.color ?? "",
        serial: d?.serial_number ?? "",
        battery: String(i.battery_health ?? d?.battery_health ?? ""),
        cycles: "",
        brand: isPhone ? (d?.brand ?? "") : "",
        quantity: i.quantity,
        unitCents: toCents(i.unit_price),
        discountCents: 0,
        isPhone,
      };
    });
  return {
    number: s.source_sale_id ? mercadoPhoneNumber(s.source_sale_id) : "",
    date: s.sold_on,
    seller: s.seller_name ?? "",
    cancelled: false,
    client: client(s.client_name, c),
    items: spread(items, toCents(s.discount)),
    payments: [],
    tradeIn: null,
    notes: "",
  };
}

const PAYMENT: Record<string, string> = {
  pix: "PIX",
  dinheiro: "DINHEIRO",
  cartao_credito: "CARTAO DE CREDITO",
  cartao_debito: "CARTAO DE DEBITO",
  crediario: "CREDIARIO",
  outro: "OUTRO",
};

export function fromSale(r: ReceiptData, devices: DeviceInfo[]): ReceiptDoc {
  const s = r.snapshot,
    find = (imei: N) => (imei ? devices.find((v) => digits(v.imei1) === digits(imei)) : undefined);
  const items = (s.items ?? []).map((raw): ReceiptItem => {
    const i = raw as typeof raw & { condition?: string; kind?: string };
    const d = find(i.imei1),
      name = i.name ?? i.model,
      isPhone = i.kind !== "product" && looksLikePhone(name, i.imei1);
    return {
      code: d?.internal_code ?? "",
      type: isPhone ? "Celular" : "",
      name,
      imei: i.imei1 ?? "",
      condition: i.condition ?? d?.condition ?? "",
      storage: i.storage ?? "",
      color: i.color ?? "",
      serial: i.serial_number ?? "",
      battery: String(d?.battery_health ?? ""),
      cycles: "",
      brand: isPhone ? (d?.brand ?? "") : "",
      quantity: i.quantity ?? 1,
      unitCents: toCents(i.unit_price ?? i.price),
      discountCents: 0,
      isPhone,
    };
  });
  const payments = (s.payments ?? []).map((p): ReceiptPayment => ({
    method: PAYMENT[p.method] ?? "OUTRO",
    details: "",
    amountCents: toCents(p.amount),
    installments: p.installments
      ? String(p.installments)
      : p.method === "cartao_credito"
        ? "1"
        : "",
  }));
  const t = s.trade_in as
      (typeof s.trade_in & { color?: string; condition?: string }) | null | undefined,
    td = find(t?.imei1);
  return {
    number: String(r.number ?? 0).padStart(6, "0"),
    date: r.date,
    seller: "",
    cancelled: r.status === "cancelada",
    client: client(
      s.client?.name ?? "",
      s.client
        ? {
            name: s.client.name ?? "",
            document: s.client.document,
            whatsapp: s.client.whatsapp,
            email: s.client.email,
            address: s.client.address,
          }
        : null,
    ),
    items: spread(items, toCents(r.original.discount)),
    payments,
    notes: "",
    tradeIn: t
      ? {
          code: td?.internal_code ?? "",
          model: t.model,
          storage: t.storage ?? "",
          color: t.color ?? "",
          battery: String(td?.battery_health ?? ""),
          imei1: t.imei1 ?? "",
          imei2: t.imei2 ?? "",
          serial: td?.serial_number ?? "",
          condition: t.condition ?? "SEMINOVO",
          valueCents: toCents(t.agreed_value),
        }
      : null,
  };
}
export function sourceImeis(source: { sale: HistoricalSale } | { receipt: ReceiptData }): string[] {
  const list =
    "sale" in source
      ? source.sale.historical_sale_items.map((i) => i.imei)
      : [
          ...(source.receipt.snapshot.items ?? []).map((i) => i.imei1),
          source.receipt.snapshot.trade_in?.imei1,
        ];
  return [...new Set(list.filter((v): v is string => !!v))];
}
