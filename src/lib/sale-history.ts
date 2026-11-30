// Importação de histórico de vendas a partir do XLS exportado pelo Mercado Phone.
// Funções puras (sem rede nem banco): leitura das linhas, agrupamento em vendas, motivos de revisão
// e o formato enviado às funções sale_history_preview / sale_history_import do banco.

export const MP_HISTORY_COLUMNS = [
  "Cliente", "Data Nascimento", "Telefone", "Rua", "Bairro", "Cidade", "Data Venda", "Tipo Venda", "Status",
  "Tipo Produto", "Aparelho", "IMEI", "Estado Produto", "Canal Venda", "Valor (R$)", "Desconto (R$)", "Vendedor",
  "Data Entrada", "Observacoes", "Saúde Bateria",
] as const;
type Col = (typeof MP_HISTORY_COLUMNS)[number];

export type HistoryLine = {
  line: number; // número da linha no Excel (cabeçalho = 1)
  client: string;
  phone: string | null;
  soldOn: string; // AAAA-MM-DD
  leadSource: string;
  status: string;
  productType: string;
  description: string;
  imei: string | null;
  condition: string | null;
  channel: string;
  priceCents: number;
  discountCents: number;
  seller: string;
  stockEntry: string | null;
  notes: string | null;
  battery: number | null;
};

export type HistoryItem = {
  kind: "aparelho" | "produto";
  productType: string;
  description: string;
  imei: string | null;
  condition: string | null;
  battery: number | null;
  quantity: number;
  priceCents: number;
  stockEntry: string | null;
  lines: number[];
};

export type HistorySale = {
  key: string;
  soldOn: string;
  client: string;
  phone: string | null;
  seller: string;
  channel: string;
  leadSource: string;
  items: HistoryItem[];
  lines: number[];
  itemsTotalCents: number;
  discountCents: number;
  totalCents: number;
  devices: number;
  reasons: string[]; // pedem revisão antes de importar
  notes: string[]; // só informam
};

export type ParsedSheet =
  | { ok: true; lines: HistoryLine[]; sheetTotalCents: number | null; invalid: Array<{ line: number; reason: string }>; ignored: Array<{ line: number; reason: string }> }
  | { ok: false; error: string };

const clean = (v: unknown) => (v == null ? "" : String(v).replace(/\s+/g, " ").trim());
const upper = (v: string) => v.toLocaleUpperCase("pt-BR");

/** "3.950,00", "150,00", 0, 4240.5 -> centavos. null quando não dá para ler. */
export function parseMoneyCents(v: unknown): number | null {
  if (v == null || v === "") return 0;
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) : null;
  const s = clean(v).replace(/^R\$\s?/, "");
  if (!s) return 0;
  if (/^-?\d{1,3}(\.\d{3})*(,\d{1,2})?$/.test(s) || /^-?\d+(,\d{1,2})?$/.test(s)) {
    const [int, dec = ""] = s.replace(/\./g, "").split(",");
    const sign = int!.startsWith("-") ? -1 : 1;
    return sign * (Math.abs(Number(int)) * 100 + Number(dec.padEnd(2, "0")));
  }
  if (/^-?\d+\.\d{1,2}$/.test(s)) return Math.round(Number(s) * 100);
  return null;
}

/** "30/11/2026" ou número de série do Excel -> "2026-11-30". */
export function parseDate(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 20000 && v < 80000) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  const m = clean(v).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  const iso = `${yyyy}-${mm!.padStart(2, "0")}-${dd!.padStart(2, "0")}`;
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}

/** IMEI de 15 dígitos. Números do Excel são inteiros exatos até 2^53, e IMEI cabe. */
export function parseImei(v: unknown): { imei: string | null; invalid: boolean } {
  if (v == null || v === "") return { imei: null, invalid: false };
  const s = typeof v === "number" ? (Number.isSafeInteger(v) ? String(v) : "") : clean(v).replace(/\D/g, "");
  if (!s) return { imei: null, invalid: typeof v === "number" || clean(v) !== "" };
  return /^\d{15}$/.test(s) ? { imei: s, invalid: false } : { imei: null, invalid: true };
}

/** Mesma regra do banco (wa_phone_key): 55 + DDD + últimos 8 dígitos. */
export function phoneKey(phone: string | null): string | null {
  const d = (phone ?? "").replace(/\D/g, "");
  if (d.length < 10) return null;
  const e = d.length <= 11 ? `55${d}` : d;
  return e.startsWith("55") && (e.length === 12 || e.length === 13) ? `55${e.slice(2, 4)}${e.slice(-8)}` : e;
}

/** Lê as linhas da planilha (primeira linha = cabeçalho). */
export function parseHistorySheet(rows: unknown[][]): ParsedSheet {
  if (!rows.length) return { ok: false, error: "A planilha está vazia." };
  const header = (rows[0] ?? []).map(clean);
  const missing = MP_HISTORY_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length) return { ok: false, error: `Esta planilha não está no formato exportado pelo Mercado Phone. Faltam as colunas: ${missing.join(", ")}.` };
  const idx = Object.fromEntries(MP_HISTORY_COLUMNS.map((c) => [c, header.indexOf(c)])) as Record<Col, number>;
  const lines: HistoryLine[] = [];
  const invalid: Array<{ line: number; reason: string }> = [];
  const ignored: Array<{ line: number; reason: string }> = [];
  let sheetTotalCents: number | null = null;

  rows.slice(1).forEach((row, i) => {
    const line = i + 2;
    const get = (c: Col) => row[idx[c]];
    if (row.every((v) => clean(v) === "")) return;
    const soldRaw = clean(get("Data Venda"));
    const status = clean(get("Status")).toLowerCase();
    if (!soldRaw && !status) {
      // Última linha da exportação: total geral, sem data nem status.
      const t = parseMoneyCents(get("Valor (R$)"));
      if (t != null && t > 0) { sheetTotalCents = t; ignored.push({ line, reason: "Linha de total da planilha" }); }
      else ignored.push({ line, reason: "Linha sem data e sem status" });
      return;
    }
    if (status !== "concluido") { ignored.push({ line, reason: `Status "${clean(get("Status")) || "vazio"}": só vendas concluídas entram no histórico` }); return; }
    const soldOn = parseDate(get("Data Venda"));
    const price = parseMoneyCents(get("Valor (R$)"));
    const discount = parseMoneyCents(get("Desconto (R$)"));
    const imei = parseImei(get("IMEI"));
    const client = clean(get("Cliente"));
    const problems = [
      !soldOn && "data da venda ilegível",
      price == null && "valor ilegível",
      price != null && price < 0 && "valor negativo",
      discount == null && "desconto ilegível",
      !client && "sem nome do cliente",
      !clean(get("Aparelho")) && "sem descrição do item",
      imei.invalid && "IMEI sem 15 dígitos",
    ].filter(Boolean) as string[];
    if (problems.length) { invalid.push({ line, reason: problems.join("; ") }); return; }
    const battery = Number(clean(get("Saúde Bateria")));
    lines.push({
      line, client, phone: clean(get("Telefone")) || null, soldOn: soldOn!, leadSource: clean(get("Tipo Venda")), status,
      productType: clean(get("Tipo Produto")), description: clean(get("Aparelho")), imei: imei.imei,
      condition: clean(get("Estado Produto")) || null, channel: clean(get("Canal Venda")), priceCents: price!, discountCents: discount!,
      seller: clean(get("Vendedor")), stockEntry: parseDate(get("Data Entrada")), notes: clean(get("Observacoes")) || null,
      battery: clean(get("Saúde Bateria")) && Number.isInteger(battery) && battery >= 0 && battery <= 100 ? battery : null,
    });
  });
  return { ok: true, lines, sheetTotalCents, invalid, ignored };
}

const saleKey = (l: HistoryLine) =>
  [upper(l.client), phoneKey(l.phone) ?? "", l.soldOn, upper(l.seller), upper(l.channel), upper(l.leadSource), l.status].join("\u0001");
const isPhoneType = (t: string) => ["CELULAR", "IP RECONDICIONADO"].includes(upper(t));

/** Agrupa as linhas em vendas (mesmo cliente, telefone, data, vendedor, canal, "Tipo Venda" e status). */
export function groupHistorySales(lines: HistoryLine[]): HistorySale[] {
  const groups = new Map<string, HistoryLine[]>();
  for (const l of lines) groups.set(saleKey(l), [...(groups.get(saleKey(l)) ?? []), l]);

  const imeiSales = new Map<string, Set<string>>();
  const clientDay = new Map<string, number>();
  for (const [key, ls] of groups) {
    for (const l of ls) if (l.imei) imeiSales.set(l.imei, (imeiSales.get(l.imei) ?? new Set()).add(key));
    const cd = [upper(ls[0]!.client), phoneKey(ls[0]!.phone) ?? "", ls[0]!.soldOn].join("\u0001");
    clientDay.set(cd, (clientDay.get(cd) ?? 0) + 1);
  }

  return [...groups.entries()].map(([key, ls]) => {
    const first = ls[0]!;
    const reasons: string[] = [];
    const notes: string[] = [];
    // Itens: linhas idênticas sem IMEI viram quantidade; com IMEI, cada linha é um aparelho.
    const items: HistoryItem[] = [];
    let repeated = 0;
    for (const l of ls) {
      const same = !l.imei && items.find((it) => !it.imei && it.description === l.description && it.priceCents === l.priceCents && it.productType === l.productType && it.stockEntry === l.stockEntry);
      if (same) { same.quantity++; same.lines.push(l.line); repeated++; continue; }
      items.push({ kind: l.imei ? "aparelho" : "produto", productType: l.productType, description: l.description, imei: l.imei, condition: l.condition, battery: l.battery, quantity: 1, priceCents: l.priceCents, stockEntry: l.stockEntry, lines: [l.line] });
    }
    const devices = items.filter((it) => it.kind === "aparelho");
    const itemsTotalCents = items.reduce((s, it) => s + it.priceCents * it.quantity, 0);
    const discountCents = ls.reduce((s, l) => s + l.discountCents, 0);

    const dupImei = devices.filter((d, i) => devices.findIndex((x) => x.imei === d.imei) !== i);
    if (dupImei.length) reasons.push(`O mesmo IMEI aparece mais de uma vez nesta venda (linhas ${dupImei.flatMap((d) => d.lines).join(", ")}).`);
    if (devices.length > 1) reasons.push(`${devices.length} aparelhos com o mesmo cliente, data e vendedor: pode ser uma venda só ou ${devices.length} vendas.`);
    const cd = [upper(first.client), phoneKey(first.phone) ?? "", first.soldOn].join("\u0001");
    if ((clientDay.get(cd) ?? 0) > 1) reasons.push("Mesmo cliente e data em outra venda da planilha, com vendedor, canal ou \"Tipo Venda\" diferente: confirme se são vendas separadas.");
    for (const d of devices) {
      if ((imeiSales.get(d.imei!)?.size ?? 0) > 1) reasons.push(`O IMEI final ${d.imei!.slice(-4)} aparece em outra venda da planilha (linha ${d.lines.join(", ")}).`);
    }
    for (const l of ls) {
      if (!l.imei && isPhoneType(l.productType) && l.priceCents > 0 && /^(IPHONE|IP\b|APARELHO)/.test(upper(l.description)))
        reasons.push(`Aparelho sem IMEI na linha ${l.line} (${l.description}).`);
      if (l.imei && !isPhoneType(l.productType)) notes.push(`Linha ${l.line}: item com IMEI marcado como "${l.productType}"; entra como aparelho.`);
      if (!l.imei && isPhoneType(l.productType) && l.priceCents === 0) notes.push(`Linha ${l.line}: "${l.description}" marcado como "${l.productType}"; entra como produto.`);
      if (l.stockEntry && l.stockEntry > l.soldOn) notes.push(`Linha ${l.line}: data de entrada no estoque depois da venda.`);
      if (l.notes) notes.push(`Linha ${l.line}: observação "${l.notes}".`);
    }
    const nonDevice = items.filter((it) => it.kind === "produto").reduce((s, it) => s + it.quantity, 0);
    if (nonDevice >= 20) reasons.push(`${nonDevice} itens sem aparelho na mesma venda: confirme se é uma venda ou um ajuste de estoque.`);
    if (repeated) notes.push(`${repeated} linha(s) idêntica(s) contada(s) como unidade a mais.`);
    if (!phoneKey(first.phone)) notes.push("Sem telefone: o cliente fica só pelo nome.");

    return {
      key, soldOn: first.soldOn, client: first.client, phone: first.phone, seller: first.seller, channel: first.channel, leadSource: first.leadSource,
      items, lines: ls.map((l) => l.line), itemsTotalCents, discountCents, totalCents: itemsTotalCents - discountCents, devices: devices.length,
      reasons: [...new Set(reasons)], notes: [...new Set(notes)],
    };
  }).sort((a, b) => (a.soldOn === b.soldOn ? a.lines[0]! - b.lines[0]! : a.soldOn < b.soldOn ? 1 : -1));
}

const reais = (cents: number) => (cents / 100).toFixed(2);

/** Formato enviado ao banco (valores em reais com 2 casas, como numeric(12,2)). */
export function historyPayload(s: HistorySale, reviewNote?: string | null) {
  return {
    sold_on: s.soldOn,
    client_name: s.client,
    client_phone: s.phone,
    seller_name: s.seller || null,
    channel: s.channel || null,
    lead_source: s.leadSource || null,
    payment_method: null,
    discount: reais(s.discountCents),
    review_note: reviewNote ?? null,
    items: s.items.map((it) => ({
      kind: it.kind, product_type: it.productType || null, description: it.description, imei: it.imei, condition: it.condition,
      battery_health: it.battery, quantity: it.quantity, unit_price: reais(it.priceCents), stock_entry_date: it.stockEntry, lines: it.lines,
    })),
  };
}

export type PreviewResult = {
  index: number;
  fingerprint: string;
  duplicate: boolean;
  imeis_sold_in_gestao: string[];
  imeis_in_history: string[];
  imeis_in_stock: Array<{ imei: string; status: string }>;
  client_matches: number;
};

const STOCK_LABEL: Record<string, string> = {
  em_transito: "em trânsito", em_conferencia: "em conferência", disponivel: "disponível", reservado: "reservado",
  em_assistencia: "em assistência", vendido: "vendido", devolvido_fornecedor: "devolvido ao fornecedor", devolvido_cliente: "devolvido ao cliente",
};

export type ClassifiedSale = HistorySale & { group: "pronta" | "duplicada" | "revisao"; duplicateReason: string | null; linkedClient: boolean };

/** Junta os motivos da planilha com a conferência do banco. Mesmas regras que o banco aplica ao gravar. */
export function classifyHistorySales(sales: HistorySale[], preview: PreviewResult[]): ClassifiedSale[] {
  return sales.map((s, i) => {
    const p = preview.find((x) => x.index === i);
    const reasons = [...s.reasons];
    const notes = [...s.notes];
    let duplicateReason: string | null = null;
    if (p?.duplicate) duplicateReason = "Já importada antes (mesma venda no histórico).";
    else if (p?.imeis_sold_in_gestao.length) duplicateReason = `Já registrada no Gestão MLI: IMEI final ${p.imeis_sold_in_gestao.map((x) => x.slice(-4)).join(", ")} está numa venda concluída.`;
    for (const imei of p?.imeis_in_history ?? []) reasons.push(`O IMEI final ${imei.slice(-4)} já está em outra venda importada.`);
    for (const d of p?.imeis_in_stock ?? []) reasons.push(`O IMEI final ${d.imei.slice(-4)} está no estoque do Gestão como "${STOCK_LABEL[d.status] ?? d.status}". A importação não altera o estoque.`);
    if (p && p.client_matches > 1) notes.push("Mais de um cliente cadastrado com esse telefone: a venda fica sem vínculo.");
    const group = duplicateReason ? "duplicada" : reasons.length ? "revisao" : "pronta";
    return { ...s, reasons: [...new Set(reasons)], notes: [...new Set(notes)], group, duplicateReason, linkedClient: p?.client_matches === 1 };
  });
}
