// Espelho do Mercado Phone: converte vendas e estoque lidos da API no formato que as funções
// mp_mirror_sale / mp_mirror_stock gravam. Funções puras, sem rede nem chave.
import type { MpInvLite, MpRemoteSale } from "./mercado-phone-import";
import { entryDate, isDeviceItem, type SourceItem } from "./stock-migration";

export type MirrorSaleItem = {
  kind: "aparelho" | "produto";
  product_id: number | null;
  product_type: string | null;
  description: string;
  imei: string | null;
  quantity: number;
  unit_price: number;
  unit_cost: number | null;
};
export type MirrorSale = {
  remote_id: string;
  sold_on: string;
  client_name: string | null;
  client_phone: string | null;
  seller_name: string | null;
  payment_method: string | null;
  total: number;
  items: MirrorSaleItem[];
};
export type MirrorInv = MpInvLite & { tipoProdutoDescricao?: string | null };
export type MirrorStockItem = {
  kind: "aparelho" | "acessorio";
  ref: string;
  model: string;
  category: string | null;
  quantity: number;
  cost: number | null;
  sale_price: number | null;
  imei1: string | null;
  imei2: string | null;
  serial: string | null;
  storage: string | null;
  color: string | null;
  condition: "novo" | "seminovo" | null;
  battery: number | null;
  acquired_at: string | null;
};

const clean = (v: unknown) => (v == null ? "" : String(v).replace(/\s+/g, " ").trim());
const digits = (v: unknown) => clean(v).replace(/\D/g, "");
const imei15 = (v: unknown) => (digits(v).length === 15 ? digits(v) : null);
const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);

export function isConcluded(s: { status?: string | null }): boolean {
  return (
    clean(s.status)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toUpperCase() === "CONCLUIDO"
  );
}

/** Venda da API → venda do espelho. Brindes (valor zero) entram como item, para o custo contar no lucro. */
export function toMirrorSale(s: MpRemoteSale, inv: Map<number, MirrorInv>): MirrorSale {
  const items = (s.itens ?? []).map((it): MirrorSaleItem => {
    const p = it.produtoId ? inv.get(it.produtoId) : undefined;
    const name =
      clean(p?.aparelhoDescricao || p?.nome || p?.descricao || it.produtoNome) || "Produto";
    const type = clean(p?.tipoProdutoDescricao) || null;
    const imei = imei15(p?.imei);
    const imei2 = imei15(p?.imei2);
    const device = Boolean(imei || clean(p?.serialNumber));
    return {
      kind: device ? "aparelho" : "produto",
      product_id: it.produtoId ?? null,
      product_type: type,
      description: [
        type,
        name,
        imei && `IMEI: ${imei}`,
        imei2 && `IMEI 2: ${imei2}`,
        it.produtoId && `Id: ${it.produtoId}`,
      ]
        .filter(Boolean)
        .join(" - "),
      imei,
      quantity: Math.max(1, Math.round(Number(it.quantidade ?? 1))),
      unit_price: Math.max(0, cents(it.valorUnitario)) / 100,
      unit_cost: p?.custo ?? null,
    };
  });
  const forms = [
    ...new Set(
      (s.pagamentos ?? [])
        .filter((p) => cents(p.valor) > 0)
        .map((p) => clean(p.formaPagamentoDescricao))
        .filter(Boolean),
    ),
  ];
  return {
    remote_id: String(s.id),
    sold_on: clean(s.dataVenda).slice(0, 10),
    client_name: clean(s.cliente?.nome || s.clienteNome) || null,
    client_phone: clean(s.cliente?.telefone) || null,
    seller_name: clean(s.vendedorNome) || null,
    payment_method:
      forms.length <= 1 ? (forms[0] ?? null) : `${forms.slice(0, -1).join(", ")} e ${forms.at(-1)}`,
    total: cents(s.totalVenda) / 100,
    items,
  };
}

/** "123 - IPHONE 12 - PRETO - 64GB - Estado: SEMINOVO - IMEI: …" → cor, capacidade e condição. */
export function parseDescription(text: string | null) {
  const parts = clean(text)
    .split(/\s+-\s+/)
    .map((x) => x.replace(/^-+|-+$/g, "").trim())
    .filter(Boolean);
  const state = parts.findIndex((p) => /^Estado:/i.test(p));
  const mid = parts
    .slice(2, state < 0 ? undefined : state)
    .filter((p) => !/^(IMEI|SN|Bateria)\b/i.test(p));
  const st = mid.map((p) => /^(\d{1,4})\s?(GB|TB)$/i.exec(p)).find(Boolean);
  const cond =
    state < 0
      ? ""
      : parts[state]!.replace(/^Estado:/i, "")
          .trim()
          .toUpperCase();
  return {
    storage: st ? `${st[1]} ${st[2]!.toUpperCase()}` : null,
    color: mid.find((p) => !/^\d{1,4}\s?(GB|TB)$/i.test(p)) ?? null,
    condition: /^(NOVO|LACRADO)/.test(cond)
      ? ("novo" as const)
      : cond
        ? ("seminovo" as const)
        : null,
  };
}

/** Estoque com saldo da API → linhas do espelho (uma por produto do Mercado Phone, `mp:<id>`). */
export function toMirrorStock(items: SourceItem[]): MirrorStockItem[] {
  return items
    .filter((i) => i.id != null && Number(i.quantidade) > 0)
    .map((i) => {
      const device = isDeviceItem(i);
      const d = device ? parseDescription(i.descricao) : null;
      const imei1 = device ? imei15(i.imei) : null;
      const imei2 = device ? imei15(i.imei2) : null;
      const battery = Number(i.saudeBateria);
      return {
        kind: device ? "aparelho" : "acessorio",
        ref: `mp:${i.id}`,
        model: (clean(i.aparelhoDescricao || i.nome || i.descricao) || "Produto").slice(0, 200),
        category: clean(i.tipoProdutoDescricao) || null,
        quantity: Math.trunc(Number(i.quantidade)),
        cost: i.custo,
        sale_price: i.precoVenda,
        imei1,
        imei2: imei2 === imei1 ? null : imei2,
        serial: device ? clean(i.serialNumber) || null : null,
        storage: d?.storage ?? null,
        color: d?.color ?? null,
        condition: d?.condition ?? null,
        battery:
          device && Number.isInteger(battery) && battery > 0 && battery <= 100 ? battery : null,
        acquired_at: device ? entryDate(i.dataEntrada) : null,
      };
    });
}
