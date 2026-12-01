// Importação por PDF (estoque e vendas) — funções puras, sem rede nem banco.
// Entrada: as linhas de texto de cada página (com a posição de cada pedaço), vindas do leitor de PDF ou do OCR.
// Saída: vendas (para o histórico de vendas) e linhas de estoque (aparelhos e acessórios) para revisão.
// IMEI, série e SKU ficam sempre como texto. Datas e valores no formato brasileiro.
import { parseDate, parseMoneyCents } from "./sale-history";

export type PdfCell = { x: number; w: number; text: string };
export type PdfLine = { page: number; index: number; y: number; text: string; cells: PdfCell[] };
export type PdfPage = {
  page: number;
  lines: PdfLine[];
  source: "texto" | "ocr";
  confidence: number | null;
  chars: number;
};

const clean = (v: unknown) => (v == null ? "" : String(v).replace(/\s+/g, " ").trim());
const upper = (v: string) => clean(v).toLocaleUpperCase("pt-BR");
const noAccents = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "");
const key = (v: string) => noAccents(upper(v));

/** Página com pouco texto (provavelmente escaneada) ou OCR com confiança baixa: precisa de revisão. */
export function pageQuality(p: PdfPage): { ok: boolean; reason: string | null } {
  if (p.source === "ocr" && (p.confidence ?? 0) < 70)
    return {
      ok: false,
      reason: `Leitura por OCR com confiança ${Math.round(p.confidence ?? 0)}%: confira os campos desta página.`,
    };
  if (p.chars < 20) return { ok: false, reason: "Página sem texto legível." };
  return { ok: true, reason: null };
}

export const cents = (v: string | null | undefined): number | null =>
  v == null || !clean(v) ? null : parseMoneyCents(clean(v));
export const brDate = (v: string | null | undefined): string | null =>
  v ? parseDate(clean(v)) : null;

// ---------------- Descrição de produto do Mercado Phone ----------------

export type ParsedProduct = {
  kind: "aparelho" | "produto";
  productType: string;
  model: string;
  storage: string | null;
  color: string | null;
  condition: "novo" | "seminovo" | null;
  imei: string | null;
  imei2: string | null;
  serial: string | null;
  battery: number | null;
  mpId: string | null;
  brand: string | null;
  category: string;
};

const DEVICE_TYPES =
  /^(CELULAR|CELULARES|SMARTPHONE|APARELHO|IPHONE|IPAD|TABLET|SMARTWATCH|RELOGIO|APPLE WATCH|MACBOOK|NOTEBOOK)\b/;
const DEVICE_NAME = /\b(IPHONE|IPAD|APPLE WATCH|MACBOOK|GALAXY|REDMI|XIAOMI|MOTO G)\b/;
const CONDITION_WORDS = /^(SEMI ?NOVO|NOVO|LACRADO|USADO|VITRINE|RECONDICIONADO|CPO)$/;
const BRANDS = /^(APPLE|SAMSUNG|XIAOMI|MOTOROLA|GSHIELD|JBL|BASEUS|ANKER)$/;

const ACCESSORY_WORDS =
  /\b(CAPA|CASE|CAPINHA|PELICULA|CANETA|RING LIGHT|AIR ?TAG|CABO|CARREGADOR|FONTE|FONE|AIRPODS?|SUPORTE|PULSEIRA|ADAPTADOR|PEN ?DRIVE|CARTAO DE MEMORIA|POWER ?BANK|BATERIA EXTERNA|ACESSORIO)/;

/** "Celular - IPHONE 14 - IMEI: 3506… - SEMINOVO - 128GB - MEIA NOITE - KD7XPC2150 - Id: 11900239 - Saúde bateria: 78 - … - APPLE" */
export function parseMpProduct(description: string): ParsedProduct {
  const text = clean(description);
  const parts = text
    .split(/\s+-\s+/)
    .map(clean)
    .filter(Boolean);
  // Relatório de estoque: "Celular - 12778414 - IPHONE 17 PRO MAX - ..." (código do produto antes do nome).
  let leadId: string | null = null;
  const idAt =
    parts.length > 1 && /^\d{5,10}$/.test(parts[1]!)
      ? 1
      : /^\d{5,10}$/.test(parts[0] ?? "")
        ? 0
        : -1;
  if (idAt >= 0) leadId = parts.splice(idAt, 1)[0]!;
  const U = key(text);
  const imei = /IMEI:?\s*(\d{15})\b/i.exec(text)?.[1] ?? /\b(\d{15})\b/.exec(text)?.[1] ?? null;
  const imei2Raw = /IMEI\s*2:?\s*(\d{15})\b/i.exec(text)?.[1] ?? null;
  const imei2 = imei2Raw && imei2Raw !== imei ? imei2Raw : null;
  const snM = /\b(?:SN|S\/N|SERIAL|N[ºo°]? ?S[ÉE]RIE):?\s*([A-Z0-9]{8,14})\b/i.exec(text);
  const mpId = /\bId:\s*(\d{3,})/i.exec(text)?.[1] ?? leadId;
  const battery = (() => {
    const b = /Sa[uú]de\s+bateria:?\s*(\d{1,3})/i.exec(text)?.[1];
    const n = b ? Number(b) : NaN;
    return n >= 1 && n <= 100 ? n : null;
  })();
  const storageM = /\b(\d{2,4})\s?(GB|TB)\b/i.exec(text);
  const storage = storageM ? `${storageM[1]} ${storageM[2]!.toUpperCase()}` : null;
  const condition = /\bSEMI ?NOVO\b|\bUSADO\b|\bVITRINE\b|\bRECONDICIONADO\b/.test(U)
    ? "seminovo"
    : /\b(NOVO|LACRADO)\b/.test(U)
      ? "novo"
      : null;
  const productType = parts.length > 1 ? parts[0]! : "";
  const accessoryWords = ACCESSORY_WORDS.test(U);
  const isDevice =
    !!imei ||
    !!snM ||
    (DEVICE_TYPES.test(key(productType)) && !accessoryWords) ||
    (DEVICE_NAME.test(U) && !accessoryWords);
  let model = parts.length > 1 ? parts[1]! : text;
  let color: string | null = null;
  let serial: string | null = snM ? snM[1]!.toUpperCase() : null;
  let brand: string | null = null;
  for (const p of parts.slice(2)) {
    const P = key(p);
    if (
      /^IMEI|^ID:|^SAUDE|^CICLO|^ESTADO|^SN\b|^S\/N/.test(P) ||
      CONDITION_WORDS.test(P) ||
      /^\d{2,4}\s?(GB|TB)$/.test(P)
    )
      continue;
    if (BRANDS.test(P)) {
      brand = p;
      continue;
    }
    if (isDevice && !serial && /^[A-Z0-9]{8,14}$/.test(P) && /[A-Z]/.test(P) && /\d/.test(P)) {
      serial = P;
      continue;
    }
    if (isDevice && !color && /^[A-ZÇÃÕÁÉÍÓÚÊÔÂÀÜ ]{3,30}$/.test(upper(p))) {
      color = p.replace(/\S+/g, (w) => w[0]!.toUpperCase() + w.slice(1).toLowerCase());
      continue;
    }
  }
  if (!isDevice)
    model =
      parts
        .filter((p) => !/^(Id|Estado|SN):/i.test(p))
        .slice(1)
        .join(" - ") || text;
  model =
    model
      .replace(/\s*-?\s*Id:\s*\d+.*$/i, "")
      .replace(/\b(SEMI ?NOVO|NOVO|LACRADO|USADO)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim() || text;
  const category = /IPAD/.test(U)
    ? "iPad"
    : /WATCH/.test(U)
      ? "Apple Watch"
      : /MACBOOK|\bMAC\b/.test(U)
        ? "Mac"
        : "iPhone";
  return {
    kind: isDevice ? "aparelho" : "produto",
    productType,
    model,
    storage,
    color,
    condition,
    imei,
    imei2,
    serial,
    battery,
    mpId,
    brand,
    category,
  };
}

// ---------------- Vendas ----------------

export type PdfPayment = { method: string; amountCents: number; installments: number | null };
export type PdfSaleItem = {
  description: string;
  kind: "aparelho" | "produto";
  productType: string | null;
  imei: string | null;
  condition: string | null;
  battery: number | null;
  quantity: number;
  unitCents: number;
  discountCents: number;
  lineNetCents: number | null;
  unitCostCents: number | null;
  page: number;
};
export type PdfSale = {
  key: string;
  layout: string;
  pages: number[];
  sourceId: string | null;
  soldOn: string | null;
  client: string;
  phone: string | null;
  seller: string;
  status: "concluida" | "cancelada";
  items: PdfSaleItem[];
  payments: PdfPayment[];
  grossCents: number;
  discountCents: number;
  netCents: number;
  declaredTotalCents: number | null;
  /** Lucro da venda informado no relatório do Mercado Phone (coluna Lucro), quando houver. */
  profitCents?: number | null;
  costKnown: boolean;
  reasons: string[];
  notes: string[];
};

export const PAYMENT_NAMES: Array<[RegExp, string]> = [
  [/CREDITO/, "Cartão de crédito"],
  [/DEBITO/, "Cartão de débito"],
  [/PIX/, "Pix"],
  [/DINHEIRO|ESPECIE/, "Dinheiro"],
  [/CREDIARIO|CARNE|BOLETO/, "Crediário"],
  [/TROCA|USADO/, "Aparelho na troca"],
];
export function paymentLabel(raw: string): string {
  const k = key(raw);
  return PAYMENT_NAMES.find(([re]) => re.test(k))?.[1] ?? (clean(raw) || "Outro");
}
const fmt = (c: number) =>
  (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }).replace(/\s/g, " ");
export function paymentSummary(ps: PdfPayment[]): string | null {
  return ps.length
    ? ps
        .map(
          (p) =>
            `${paymentLabel(p.method)} ${fmt(p.amountCents)}${p.installments && p.installments > 1 ? ` (${p.installments}x)` : ""}`,
        )
        .join("; ")
    : null;
}

/** Recalcula totais e motivos de revisão de uma venda (chamado também depois de editar na prévia). */
export function finalizeSale(
  s: Omit<PdfSale, "grossCents" | "discountCents" | "netCents" | "costKnown" | "reasons"> & {
    reasons?: string[];
  },
): PdfSale {
  const reasons: string[] = [...(s.reasons ?? [])].filter((r) => !r.startsWith("•"));
  const grossCents = s.items.reduce((t, i) => t + i.unitCents * i.quantity, 0);
  const discountCents = s.items.reduce((t, i) => t + i.discountCents, 0);
  const netCents = grossCents - discountCents;
  if (!s.soldOn) reasons.push("• Data da venda não encontrada.");
  if (!clean(s.client)) reasons.push("• Cliente não encontrado.");
  if (!s.items.length) reasons.push("• Venda sem itens.");
  if (s.items.some((i) => i.kind === "aparelho" && !i.imei))
    reasons.push("• Aparelho sem IMEI: confira antes de importar.");
  if (s.items.some((i) => i.imei && !/^\d{15}$/.test(i.imei)))
    reasons.push("• IMEI precisa ter 15 dígitos.");
  if (s.declaredTotalCents != null && s.declaredTotalCents !== netCents)
    reasons.push(
      `• Total do PDF (${fmt(s.declaredTotalCents)}) diferente da soma dos itens (${fmt(netCents)}).`,
    );
  const paid = s.payments.reduce((t, p) => t + p.amountCents, 0);
  const notes = [...s.notes.filter((n) => !n.startsWith("•"))];
  if (s.payments.length && paid !== netCents)
    notes.push(`• Pagamentos (${fmt(paid)}) diferentes do total (${fmt(netCents)}).`);
  if (s.items.some((i) => i.unitCents === 0))
    notes.push("• Item sem valor no PDF (brinde): entra com R$ 0,00.");
  const costKnown = s.items.length > 0 && s.items.every((i) => i.unitCostCents != null);
  if (!costKnown && s.profitCents == null)
    notes.push(
      "• Lucro e custo não informados no PDF: informe o lucro na venda importada para ele entrar no Dashboard.",
    );
  if (s.status === "cancelada")
    notes.push("• Venda cancelada no PDF: fica fora da importação, como no restante do sistema.");
  return {
    ...s,
    grossCents,
    discountCents,
    netCents,
    costKnown,
    reasons: [...new Set(reasons)],
    notes: [...new Set(notes)],
  };
}

const MONEY = String.raw`(\d{1,3}(?:\.\d{3})*,\d{2})`;

function itemFromDescription(
  description: string,
  qty: number,
  unitCents: number,
  discountCents: number,
  lineNetCents: number | null,
  page: number,
): PdfSaleItem {
  const p = parseMpProduct(description);
  return {
    description: clean(description),
    kind: p.kind,
    productType: p.productType || null,
    imei: p.imei,
    condition: p.condition,
    battery: p.battery,
    quantity: qty,
    unitCents,
    discountCents,
    lineNetCents,
    unitCostCents: null,
    page,
  };
}

/**
 * Junta linhas de texto à "âncora" (linha com valores) mais próxima na vertical. Em empate, prefere a âncora
 * que não tem texto próprio (o texto quebrado pertence a ela).
 */
function groupAroundAnchors<T extends { l: PdfLine }>(
  rows: T[],
  isAnchor: (r: T) => boolean,
  hasOwnText: (r: T) => boolean,
) {
  const anchors = rows.filter(isAnchor).map((anchor) => ({ anchor, members: [anchor] as T[] }));
  if (!anchors.length) return [];
  for (const r of rows) {
    if (isAnchor(r) || !clean(r.l.text)) continue;
    const pos = (x: T) => x.l.page * 100000 + x.l.y;
    let best = anchors[0]!;
    let bestD = Infinity;
    for (const g of anchors) {
      const d = Math.abs(pos(g.anchor) - pos(r));
      const better =
        d < bestD - 0.5 ||
        (Math.abs(d - bestD) <= 0.5 && hasOwnText(best.anchor) && !hasOwnText(g.anchor));
      if (better) {
        best = g;
        bestD = d;
      }
    }
    best.members.push(r);
  }
  for (const g of anchors) g.members.sort((a, b) => a.l.page - b.l.page || a.l.y - b.l.y);
  return anchors;
}

/** Recibo A4 do Mercado Phone ("Recibo da venda: MP0009916420", seções DADOS DO PRODUTO e PAGAMENTO). */
function parseMpReceiptA4(lines: PdfLine[]): PdfSale | null {
  const texts = lines.map((l) => clean(l.text));
  const all = texts.join("\n");
  const idM =
    /Recibo da venda:\s*MP0*(\d+)/i.exec(all) ?? /RECIBO DA VENDA:\s*\n?\s*MP0*(\d+)/i.exec(all);
  if (!idM) return null;
  const seller = /VENDEDOR:\s*([^\n]+)/i.exec(all)?.[1] ?? "";
  const dateLine =
    texts.find((t) => /^\d{2}\/\d{2}\/\d{4}$/.test(t)) ??
    /(\d{2}\/\d{2}\/\d{4})/.exec(all)?.[1] ??
    null;
  const hdr = texts.findIndex((t) => /^Nome\/Raz[aã]o social/i.test(t));
  let client = "";
  let phone: string | null = null;
  if (hdr >= 0 && texts[hdr + 1]) {
    const row = texts[hdr + 1]!;
    const ph = /\(?\d{2}\)?\s?\d{4,5}-?\d{4}/.exec(row);
    phone = ph?.[0] ?? null;
    client = clean(ph ? row.slice(0, ph.index) : row.replace(/\d{3}\.\d{3}\.\d{3}-\d{2}.*$/, ""));
  }
  const start = texts.findIndex((t) => /^C[oó]d Produto Qtd/i.test(t));
  const end = texts.findIndex((t, i) => i > start && /^Total R\$/i.test(t));
  const items: PdfSaleItem[] = [];
  const qtyX =
    start >= 0 ? (lines[start]!.cells.find((c) => /^Qtd$/i.test(clean(c.text)))?.x ?? null) : null;
  if (start >= 0 && end > start && qtyX != null) {
    // Colunas: à esquerda de "Qtd" ficam código + descrição; à direita, quantidade e valores. O código e os
    // valores ficam no meio vertical da descrição quebrada em várias linhas.
    const block = lines.slice(start + 1, end).map((l) => ({
      l,
      left: clean(
        l.cells
          .filter((c) => c.x < qtyX - 2)
          .map((c) => c.text)
          .join(" "),
      ),
      right: clean(
        l.cells
          .filter((c) => c.x >= qtyX - 2)
          .map((c) => c.text)
          .join(" "),
      ),
    }));
    const groups = groupAroundAnchors(
      block,
      (b) => !!b.right,
      (b) => !!b.left.replace(/^\d{4,10}\b/, "").trim(),
    );
    const nre = new RegExp(
      String.raw`^(\d{1,4})\s+R\$\s*${MONEY}?\s*R\$\s*${MONEY}?\s*R\$\s*${MONEY}?`,
    );
    for (const g of groups) {
      const m = nre.exec(g.anchor.right);
      const desc = g.members
        .map((b) => (b === g.anchor ? b.left.replace(/^\d{4,10}\s*/, "") : b.left))
        .filter(Boolean)
        .join(" ");
      items.push(
        itemFromDescription(
          desc,
          m ? Number(m[1]) : 1,
          cents(m?.[2]) ?? 0,
          cents(m?.[3]) ?? 0,
          cents(m?.[4]),
          g.anchor.l.page,
        ),
      );
    }
  } else if (start >= 0 && end > start) {
    const block = lines.slice(start + 1, end);
    const joined = block.map((l) => clean(l.text)).join(" ");
    const re = new RegExp(
      String.raw`(\d{4,10})\s+(.+?)\s+(\d{1,4})\s+R\$\s*${MONEY}?\s*R\$\s*${MONEY}?\s*R\$\s*${MONEY}?`,
      "g",
    );
    let m: RegExpExecArray | null;
    while ((m = re.exec(joined))) {
      const qty = Number(m[3]);
      const unit = cents(m[4]) ?? 0;
      const disc = cents(m[5]) ?? 0;
      const total = cents(m[6]);
      const page = block.find((l) => clean(l.text).includes(m![1]!))?.page ?? block[0]!.page;
      items.push(itemFromDescription(m[2]!, qty, unit, disc, total, page));
    }
  }
  const totalLine = end >= 0 ? texts[end]! : "";
  const tm = new RegExp(
    String.raw`Total R\$\s*${MONEY}?\s*R\$\s*${MONEY}?\s*R\$\s*${MONEY}?`,
    "i",
  ).exec(totalLine);
  const payments: PdfPayment[] = [];
  const ps = texts.findIndex((t) => /^Forma de Pagamento\b/i.test(t));
  for (let i = ps + 1; ps >= 0 && i < texts.length; i++) {
    const t = texts[i]!;
    if (/^Total R\$/i.test(t) || /^OBSERVA/i.test(t)) break;
    const pm = new RegExp(String.raw`^(.+?)\s+R\$\s*${MONEY}(?:\s+(\d{1,2}))?$`).exec(t);
    if (pm)
      payments.push({
        method: clean(pm[1]),
        amountCents: cents(pm[2]) ?? 0,
        installments: pm[3] ? Number(pm[3]) : null,
      });
  }
  return finalizeSale({
    key: `mp-${idM[1]}`,
    layout: "Recibo A4 do Mercado Phone",
    pages: [...new Set(lines.map((l) => l.page))],
    sourceId: idM[1]!,
    soldOn: brDate(dateLine),
    client,
    phone,
    seller: clean(seller),
    status: /\bCANCELAD[AO]\b/i.test(all) ? "cancelada" : "concluida",
    items,
    payments,
    declaredTotalCents: tm ? (cents(tm[3]) ?? cents(tm[1])) : null,
    notes: [],
  });
}

/** Cupom do Mercado Phone ("Nº 9916420", "Data da venda:", PRODUTOS e PAGAMENTO em linhas quebradas). */
function parseMpReceiptCoupon(lines: PdfLine[]): PdfSale | null {
  const texts = lines.map((l) => clean(l.text));
  const all = texts.join("\n");
  const idM = /^N[º°o]\s*(\d+)/im.exec(all);
  if (!idM || !/Data da venda:/i.test(all)) return null;
  const seller = /Vendedor\(a\):\s*([^\n]+)/i.exec(all)?.[1] ?? "";
  const date = /Data da venda:\s*(\d{2}\/\d{2}\/\d{4})/i.exec(all)?.[1] ?? null;
  const client = /Cliente:\s*([^\n]+)/i.exec(all)?.[1] ?? "";
  const phone = /(?:Telefone|Celular|Fone) do cliente:\s*([^\n]+)/i.exec(all)?.[1] ?? null;
  const start = texts.findIndex((t) => /^Produto Qtd/i.test(t));
  const end = texts.findIndex((t, i) => i > start && /^Total \(R\$\):/i.test(t));
  const items: PdfSaleItem[] = [];
  let desc: string[] = [];
  let descPage = lines[start + 1]?.page ?? 1;
  for (let i = start + 1; start >= 0 && i < (end > 0 ? end : texts.length); i++) {
    const t = texts[i]!;
    const qm = new RegExp(
      String.raw`^(\d{1,4})(?:\s+${MONEY})?(?:\s+${MONEY})?(?:\s+${MONEY})?$`,
    ).exec(t);
    if (qm && desc.length) {
      const nums = [qm[2], qm[3], qm[4]].filter(Boolean).map((x) => cents(x) ?? 0);
      const unit = nums[0] ?? 0;
      const total =
        nums.length >= 2 ? nums[nums.length - 1]! : nums.length === 1 ? unit * Number(qm[1]) : null;
      const disc = nums.length === 3 ? nums[1]! : 0;
      items.push(itemFromDescription(desc.join(" "), Number(qm[1]), unit, disc, total, descPage));
      desc = [];
    } else {
      if (!desc.length) descPage = lines[i]!.page;
      desc.push(t);
    }
  }
  const declared =
    end >= 0
      ? cents(new RegExp(String.raw`Total \(R\$\):\s*${MONEY}`, "i").exec(texts[end]!)?.[1])
      : null;
  const payments: PdfPayment[] = [];
  const ps = texts.findIndex((t) => /^Forma de pagamento/i.test(t));
  const stop = texts.findIndex((t, i) => i > ps && /^_{5,}|Assinatura/i.test(t));
  const pre = new RegExp(String.raw`^(.*?)\s*${MONEY}(?:\s+(\d{1,2}))?$`);
  const pblock =
    ps >= 0
      ? lines
          .slice(ps + 1, stop > ps ? stop : undefined)
          .map((l) => ({ l, m: pre.exec(clean(l.text)) }))
      : [];
  for (const g of groupAroundAnchors(
    pblock,
    (b) => !!b.m,
    (b) => !!clean(b.m?.[1] ?? "x"),
  )) {
    const method = g.members
      .map((b) => (b === g.anchor ? clean(b.m![1]) : clean(b.l.text)))
      .filter(Boolean)
      .join(" ");
    payments.push({
      method,
      amountCents: cents(g.anchor.m![2]) ?? 0,
      installments: g.anchor.m![3] ? Number(g.anchor.m![3]) : null,
    });
  }
  return finalizeSale({
    key: `mp-${idM[1]}`,
    layout: "Cupom do Mercado Phone",
    pages: [...new Set(lines.map((l) => l.page))],
    sourceId: idM[1]!,
    soldOn: brDate(date),
    client: clean(client),
    phone: phone ? clean(phone) : null,
    seller: clean(seller),
    status: /\bCANCELAD[AO]\b/i.test(all) ? "cancelada" : "concluida",
    items,
    payments,
    declaredTotalCents: declared,
    notes: [],
  });
}

/** Separa um PDF com vários recibos (cada recibo começa no seu cabeçalho). */
function splitBy(lines: PdfLine[], starts: (t: string) => boolean): PdfLine[][] {
  const out: PdfLine[][] = [];
  for (const l of lines) {
    if (starts(clean(l.text)) || !out.length) out.push([]);
    out[out.length - 1]!.push(l);
  }
  return out;
}

export type SalesLayout = "mp_recibo" | "mp_cupom" | "tabela";
export function detectSalesLayout(pages: PdfPage[]): SalesLayout {
  const all = pages.flatMap((p) => p.lines.map((l) => clean(l.text))).join("\n");
  if (/Recibo da venda:\s*MP\d+/i.test(all) && /DADOS DO PRODUTO/i.test(all)) return "mp_recibo";
  if (/^N[º°o]\s*\d+/im.test(all) && /Data da venda:/i.test(all) && /^PRODUTOS$/im.test(all))
    return "mp_cupom";
  return "tabela";
}

export function parseSalesReceipts(pages: PdfPage[], layout: SalesLayout): PdfSale[] {
  const lines = pages.flatMap((p) => p.lines);
  if (layout === "mp_recibo")
    return splitBy(lines, (t) => /^RECIBO DE\b.*PEDIDO/i.test(t))
      .map(parseMpReceiptA4)
      .filter((s): s is PdfSale => !!s);
  if (layout === "mp_cupom")
    return splitBy(lines, (t) => /^N[º°o]\s*\d+$/i.test(t))
      .map(parseMpReceiptCoupon)
      .filter((s): s is PdfSale => !!s);
  return [];
}

// ---------------- Tabelas (relatórios) ----------------

export type TableRow = {
  key: string;
  page: number;
  lineIndex: number;
  cells: string[];
  raw: string;
};
export type Table = {
  headers: string[];
  anchors: number[];
  rows: TableRow[];
  headerPage: number | null;
};

const SKIP_LINE =
  /^(TOTAL\b|TOTAIS\b|SUBTOTAL|P[ÁA]GINA \d+|PAG\.? \d+|IMPRESSO EM|GERADO EM|EMITIDO EM)/;

/** Acha a linha de cabeçalho (a que mais casa com os nomes de coluna conhecidos) e monta as linhas da tabela. */
export function buildTable(
  pages: PdfPage[],
  vocabulary: string[],
  headerOverride?: { page: number; index: number } | null,
): Table {
  const lines = pages.flatMap((p) => p.lines);
  const score = (l: PdfLine) =>
    l.cells.filter((c) => vocabulary.some((v) => key(c.text).includes(key(v)))).length;
  let header: PdfLine | null = headerOverride
    ? (lines.find((l) => l.page === headerOverride.page && l.index === headerOverride.index) ??
      null)
    : null;
  if (!header) {
    let best = 1;
    for (const l of lines) {
      const s = score(l);
      if (l.cells.length >= 2 && s > best) {
        best = s;
        header = l;
      }
    }
  }
  if (!header) return { headers: [], anchors: [], rows: [], headerPage: null };
  // Faixa horizontal de cada coluna (o título pode continuar na linha de baixo: "Valor de" / "venda").
  const spans = header.cells.map((c) => ({ x0: c.x, x1: c.x + c.w, text: clean(c.text) }));
  let startAt = lines.indexOf(header) + 1;
  let mergedNext: PdfLine | null = null;
  const next = lines[startAt];
  if (
    next &&
    next.page === header.page &&
    next.cells.length < spans.length / 2 &&
    next.cells.every((c) => !/\d/.test(c.text)) &&
    next.y - header.y < 30
  ) {
    for (const c of next.cells) {
      const i = nearestSpan(spans, c.x, c.x + c.w);
      spans[i]!.text = clean(`${spans[i]!.text} ${c.text}`);
      spans[i]!.x0 = Math.min(spans[i]!.x0, c.x);
      spans[i]!.x1 = Math.max(spans[i]!.x1, c.x + c.w);
    }
    mergedNext = next;
    startAt++;
  }
  const headers = spans.map((s) => s.text);
  const anchors = spans.map((s) => s.x0);
  const headerKeys = new Set([key(header.text), ...(mergedNext ? [key(mergedNext.text)] : [])]);
  // Linhas de dados: o início de um registro preenche muitas colunas; as linhas seguintes (texto quebrado)
  // preenchem poucas e são juntadas ao registro anterior.
  const body = lines
    .slice(startAt)
    .filter((l) => key(l.text) && !headerKeys.has(key(l.text)) && !SKIP_LINE.test(key(l.text)));
  const split = body.map((l) => {
    const cells = headers.map(() => "");
    for (const c of l.cells) {
      const i = nearestSpan(spans, c.x, c.x + c.w);
      cells[i] = clean(`${cells[i]} ${c.text}`);
    }
    return { l, cells, filled: cells.filter(Boolean).length };
  });
  const maxFill = Math.max(0, ...split.map((x) => x.filled));
  const startMin = Math.max(2, Math.ceil(maxFill * 0.6));
  const rows: TableRow[] = [];
  for (const { l, cells, filled } of split) {
    const prev = rows[rows.length - 1];
    const hasMoney = cells.some((c) => /\d,\d{2}$/.test(c));
    if (prev && filled < startMin && !hasMoney) {
      cells.forEach((c, i) => {
        if (!c) return;
        // Número quebrado em duas linhas ("127784" + "14") volta a ser um número só.
        const glue = /^\d+$/.test(prev.cells[i] ?? "") && /^\d+$/.test(c) ? "" : " ";
        prev.cells[i] = clean(`${prev.cells[i]}${prev.cells[i] ? glue : ""}${c}`);
      });
      prev.raw = clean(`${prev.raw} ${l.text}`);
      continue;
    }
    rows.push({
      key: `p${l.page}-l${l.index}`,
      page: l.page,
      lineIndex: l.index,
      cells,
      raw: clean(l.text),
    });
  }
  return { headers, anchors, rows, headerPage: header.page };
}

/** Coluna de um pedaço de texto: a que mais se sobrepõe na horizontal (números alinhados à direita
 * começam antes do título); sem sobreposição, a mais próxima. */
function nearestSpan(spans: Array<{ x0: number; x1: number }>, x0: number, x1: number): number {
  let best = 0;
  let bestOverlap = 0;
  let bestDist = Infinity;
  spans.forEach((s, i) => {
    const overlap = Math.min(x1, s.x1) - Math.max(x0, s.x0);
    const dist = Math.abs((x0 + x1) / 2 - (s.x0 + s.x1) / 2);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = i;
    } else if (bestOverlap === 0 && overlap <= 0 && dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  });
  return best;
}

export type SalesField =
  | "sale_id"
  | "date"
  | "client"
  | "phone"
  | "seller"
  | "description"
  | "quantity"
  | "imei"
  | "unit_price"
  | "gross"
  | "discount"
  | "net"
  | "unit_cost"
  | "cost"
  | "payment"
  | "status"
  | "profit";
export const SALES_FIELDS: Array<{ field: SalesField; label: string; words: string[] }> = [
  {
    field: "sale_id",
    label: "Nº / ID da venda",
    words: [
      "n venda",
      "nº venda",
      "numero",
      "número",
      "id venda",
      "venda",
      "pedido",
      "recibo",
      "codigo venda",
    ],
  },
  { field: "date", label: "Data da venda", words: ["data"] },
  { field: "client", label: "Cliente", words: ["cliente", "comprador"] },
  { field: "phone", label: "Telefone", words: ["telefone", "celular", "fone"] },
  { field: "seller", label: "Vendedor", words: ["vendedor", "atendente"] },
  {
    field: "description",
    label: "Produto / item",
    words: ["produto", "descricao", "descrição", "item", "aparelho"],
  },
  { field: "quantity", label: "Quantidade", words: ["qtd", "quant"] },
  { field: "imei", label: "IMEI", words: ["imei"] },
  {
    field: "unit_price",
    label: "Valor unitário",
    words: ["unitario", "unitário", "valor un", "vl. unit"],
  },
  { field: "gross", label: "Valor bruto da linha", words: ["bruto", "valor"] },
  { field: "discount", label: "Desconto", words: ["desconto", "desc"] },
  { field: "net", label: "Valor líquido da linha", words: ["liquido", "líquido", "total"] },
  { field: "unit_cost", label: "Custo unitário", words: ["custo un", "custo unitario"] },
  { field: "cost", label: "Custo total da linha", words: ["custo"] },
  { field: "payment", label: "Forma de pagamento", words: ["pagamento", "forma"] },
  { field: "status", label: "Situação", words: ["status", "situacao", "situação"] },
  { field: "profit", label: "Lucro", words: ["lucro"] },
];

export type StockField =
  | "type"
  | "description"
  | "storage"
  | "color"
  | "condition"
  | "imei"
  | "serial"
  | "sku"
  | "variation"
  | "quantity"
  | "cost"
  | "price"
  | "battery"
  | "mp_id"
  | "supplier";
export const STOCK_FIELDS: Array<{ field: StockField; label: string; words: string[] }> = [
  { field: "type", label: "Tipo / categoria", words: ["tipo", "categoria", "grupo"] },
  {
    field: "description",
    label: "Produto / modelo",
    words: ["produto", "descricao", "descrição", "aparelho", "nome", "modelo"],
  },
  {
    field: "storage",
    label: "Capacidade",
    words: ["capacidade", "armazenamento", "memoria", "memória"],
  },
  { field: "color", label: "Cor", words: ["cor"] },
  { field: "condition", label: "Condição", words: ["condicao", "condição", "estado"] },
  { field: "imei", label: "IMEI", words: ["imei"] },
  { field: "serial", label: "Nº de série", words: ["serial", "serie", "série"] },
  {
    field: "sku",
    label: "SKU / código",
    words: ["sku", "codigo", "código", "cod", "referencia", "ref"],
  },
  { field: "variation", label: "Variação", words: ["variacao", "variação"] },
  {
    field: "quantity",
    label: "Quantidade",
    words: ["qtd", "quant", "quantidade", "estoque", "saldo"],
  },
  { field: "cost", label: "Custo unitário", words: ["custo"] },
  {
    field: "price",
    label: "Preço de venda",
    words: ["preco", "preço", "valor de venda", "venda", "valor"],
  },
  { field: "battery", label: "Saúde da bateria", words: ["bateria", "saude", "saúde", "bat"] },
  { field: "mp_id", label: "Id do Mercado Phone", words: ["id", "cod."] },
  { field: "supplier", label: "Fornecedor", words: ["fornecedor"] },
];

/** Sugere o mapeamento coluna → campo pelo nome do cabeçalho (o usuário pode ajustar na prévia). */
export function guessMapping<F extends string>(
  headers: string[],
  fields: Array<{ field: F; words: string[] }>,
): Partial<Record<F, number>> {
  const out: Partial<Record<F, number>> = {};
  const used = new Set<number>();
  // Mais específico primeiro (palavras longas), para "custo un" ganhar de "custo" e "valor un" de "valor".
  const pairs = fields
    .flatMap((f) => f.words.map((w) => ({ f: f.field, w: key(w) })))
    .sort((a, b) => b.w.length - a.w.length);
  for (const { f, w } of pairs) {
    if (out[f] != null) continue;
    // Palavras curtas ("id", "cor", "qtd") só valem como palavra inteira: "id" não pode casar com "Disponibilidade".
    const hit = (h: string) =>
      w.length <= 3
        ? new RegExp(`(^|[^A-Z0-9])${w}([^A-Z0-9]|$)`).test(key(h))
        : key(h).includes(w);
    const i = headers.findIndex((h, idx) => !used.has(idx) && hit(h));
    if (i >= 0) {
      out[f] = i;
      used.add(i);
    }
  }
  return out;
}

const cell = <F extends string>(row: TableRow, map: Partial<Record<F, number>>, f: F) =>
  map[f] != null ? clean(row.cells[map[f]!]) : "";

/** Linhas de um relatório de vendas → vendas (itens agrupados pelo ID da venda; sem ID, por data + cliente + vendedor). */
export function salesFromTable(table: Table, map: Partial<Record<SalesField, number>>): PdfSale[] {
  const groups = new Map<string, { rows: TableRow[]; byId: boolean }>();
  for (const r of table.rows) {
    const id = cell(r, map, "sale_id").replace(/^MP0*/i, "");
    const date = brDate(cell(r, map, "date"));
    const k = id
      ? `id:${id}`
      : `sem-id:${date}|${key(cell(r, map, "client"))}|${key(cell(r, map, "seller"))}`;
    if (!id && !date && !cell(r, map, "description")) continue;
    const g = groups.get(k) ?? { rows: [], byId: !!id };
    g.rows.push(r);
    groups.set(k, g);
  }
  return [...groups.entries()].map(([k, g]) => {
    const first = g.rows[0]!;
    const items: PdfSaleItem[] = g.rows.map((r) => {
      const qty = Number(cell(r, map, "quantity").replace(/\D/g, "")) || 1;
      const disc = cents(cell(r, map, "discount")) ?? 0;
      const unitP = cents(cell(r, map, "unit_price"));
      const gross = cents(cell(r, map, "gross"));
      const net = cents(cell(r, map, "net"));
      const unit =
        unitP ??
        (gross != null
          ? Math.round(gross / qty)
          : net != null
            ? Math.round((net + disc) / qty)
            : 0);
      const ucost = cents(cell(r, map, "unit_cost"));
      const lcost = cents(cell(r, map, "cost"));
      const desc = cell(r, map, "description") || `Venda ${cell(r, map, "sale_id") || ""}`.trim();
      const it = itemFromDescription(desc, qty, unit, disc, net, r.page);
      const imei = cell(r, map, "imei").replace(/\D/g, "");
      if (imei) {
        it.imei = imei;
        it.kind = "aparelho";
      }
      it.unitCostCents = ucost ?? (lcost != null ? Math.round(lcost / qty) : null);
      return it;
    });
    const payRaw = cell(first, map, "payment");
    const statusRaw = key(g.rows.map((r) => cell(r, map, "status")).join(" "));
    return finalizeSale({
      key: k,
      layout: "Relatório em tabela",
      pages: [...new Set(g.rows.map((r) => r.page))],
      sourceId: g.byId ? k.slice(3) : null,
      soldOn: brDate(cell(first, map, "date")),
      client: cell(first, map, "client"),
      phone: cell(first, map, "phone") || null,
      seller: cell(first, map, "seller"),
      status: /CANCEL/.test(statusRaw) ? "cancelada" : "concluida",
      items,
      payments: payRaw
        ? [
            {
              method: payRaw,
              amountCents: items.reduce(
                (t, i) => t + i.unitCents * i.quantity - i.discountCents,
                0,
              ),
              installments: null,
            },
          ]
        : [],
      declaredTotalCents: null,
      profitCents: g.rows.some((r) => cents(cell(r, map, "profit")) != null)
        ? g.rows.reduce((t, r) => t + (cents(cell(r, map, "profit")) ?? 0), 0)
        : null,
      reasons: g.byId
        ? []
        : [
            "Venda sem número no PDF: itens agrupados por data, cliente e vendedor. Confira se é uma venda só.",
          ],
      notes: [],
    });
  });
}

/** Formato enviado ao banco (sale_history_preview / sale_history_import). */
export function salePayload(s: PdfSale, reviewNote?: string | null) {
  const r2 = (c: number) => (c / 100).toFixed(2);
  return {
    source_sale_id: s.sourceId,
    sold_on: s.soldOn,
    client_name: clean(s.client),
    client_phone: s.phone,
    seller_name: clean(s.seller) || null,
    channel: null,
    lead_source: null,
    payment_method: paymentSummary(s.payments),
    discount: r2(s.discountCents),
    review_note: reviewNote ?? null,
    items: s.items.map((i) => ({
      kind: i.kind,
      product_type: i.productType,
      description: clean(i.description),
      imei: i.imei || null,
      condition: i.condition,
      battery_health: i.battery,
      quantity: i.quantity,
      unit_price: r2(i.unitCents),
      unit_cost: i.unitCostCents == null ? null : r2(i.unitCostCents),
      stock_entry_date: null,
      lines: [i.page],
    })),
  };
}

// ---------------- Estoque ----------------

export type StockRow = {
  key: string;
  page: number;
  raw: string;
  kind: "aparelho" | "acessorio";
  ambiguous: boolean;
  include: boolean;
  description: string;
  model: string;
  storage: string | null;
  color: string | null;
  condition: "novo" | "seminovo" | null;
  category: string;
  imei: string | null;
  imei2: string | null;
  serial: string | null;
  battery: number | null;
  externalRef: string | null;
  supplier: string | null;
  sku: string | null;
  variation: string | null;
  quantity: number | null;
  costCents: number | null;
  priceCents: number | null;
  reasons: string[];
};

/** Classifica e valida uma linha de estoque (também depois de editada na prévia). */
export function checkStockRow(
  r: Omit<StockRow, "reasons" | "ambiguous"> & { ambiguous?: boolean },
): StockRow {
  const reasons: string[] = [];
  if (r.kind === "aparelho") {
    if (!r.imei && !r.serial)
      reasons.push(
        (r.quantity ?? 1) > 1
          ? `${r.quantity} aparelhos sem IMEI/série individual: cadastre um por linha.`
          : "Aparelho sem IMEI nem número de série.",
      );
    if (r.imei && !/^\d{15}$/.test(r.imei)) reasons.push("IMEI precisa ter 15 dígitos.");
    if (r.imei2 && !/^\d{15}$/.test(r.imei2)) reasons.push("IMEI 2 precisa ter 15 dígitos.");
    if ((r.quantity ?? 1) > 1 && (r.imei || r.serial))
      reasons.push("Linha com IMEI/série e quantidade maior que 1: confira.");
    if (!clean(r.model)) reasons.push("Sem modelo.");
  } else {
    if (r.quantity == null || r.quantity < 0 || !Number.isInteger(r.quantity))
      reasons.push("Quantidade inválida ou ausente.");
    if (!clean(r.description)) reasons.push("Sem nome.");
  }
  if (r.ambiguous) reasons.push("Classificação incerta: confirme se é aparelho ou acessório.");
  return { ...r, ambiguous: !!r.ambiguous, reasons };
}

export function stockFromTable(table: Table, map: Partial<Record<StockField, number>>): StockRow[] {
  return table.rows.map((row) => {
    const description = cell(row, map, "description") || row.raw;
    const mpId = cell(row, map, "mp_id").replace(/\D/g, "");
    const type = cell(row, map, "type");
    const p = parseMpProduct(type ? `${type} - ${description}` : description);
    const imeiCell = cell(row, map, "imei").replace(/\D/g, "");
    const imei = imeiCell || p.imei;
    const serial = (cell(row, map, "serial").toUpperCase() || p.serial) ?? null;
    // "Padrão MP" junta quantidade e data de entrada na mesma coluna ("14 25/11/2026"): vale o número inicial.
    const qtyRaw = cell(row, map, "quantity")
      .replace(/\s+\d{2}\/\d{2}\/\d{4}.*$/, "")
      .replace(/\./g, "")
      .replace(",", ".");
    const quantity = qtyRaw && /^-?\d+(\.0+)?$/.test(qtyRaw) ? Number(qtyRaw) : null;
    const U = key(`${type} ${description}`);
    const looksDevice = !!imei || !!serial || p.kind === "aparelho";
    const looksAccessory = ACCESSORY_WORDS.test(U);
    // Com IMEI/série é aparelho; palavra de acessório sem IMEI é acessório (o Mercado Phone às vezes marca
    // película como "Celular"); a dúvida fica só quando aparece IMEI junto com palavra de acessório.
    const kind: StockRow["kind"] =
      imei || serial
        ? "aparelho"
        : looksAccessory
          ? "acessorio"
          : looksDevice
            ? "aparelho"
            : "acessorio";
    const ambiguous =
      (!!(imei || serial) && looksAccessory) ||
      (!looksDevice && !looksAccessory && /\b(APPLE|IPHONE|IPAD|WATCH)\b/.test(U));
    const condRaw = key(cell(row, map, "condition"));
    const condition = condRaw
      ? /SEMI|USADO|VITRINE/.test(condRaw)
        ? "seminovo"
        : /NOVO|LACRADO/.test(condRaw)
          ? "novo"
          : p.condition
      : p.condition;
    const storageCell = cell(row, map, "storage");
    const bat = Number(cell(row, map, "battery").replace(/\D/g, ""));
    return checkStockRow({
      key: row.key,
      page: row.page,
      raw: row.raw,
      kind,
      ambiguous,
      include: true,
      description: kind === "acessorio" ? p.model : description,
      model: p.model,
      imei2: p.imei2,
      externalRef: mpId ? `mp:${mpId}` : null,
      supplier: cell(row, map, "supplier") || null,
      storage: storageCell
        ? /\d\s*(GB|TB)/i.test(storageCell)
          ? storageCell.toUpperCase().replace(/(\d)\s*(GB|TB)/, "$1 $2")
          : `${storageCell.replace(/\D/g, "")} GB`
        : p.storage,
      color: cell(row, map, "color") || p.color,
      condition,
      category: p.category,
      imei: imei || null,
      serial: serial || null,
      battery: bat >= 1 && bat <= 100 ? bat : p.battery,
      sku: cell(row, map, "sku") || null,
      variation: cell(row, map, "variation") || null,
      quantity: kind === "aparelho" && quantity == null ? 1 : quantity,
      // "0,00" no relatório quer dizer valor não cadastrado: fica em branco, nunca R$ 0.
      costCents: cents(cell(row, map, "cost")) || null,
      priceCents: cents(cell(row, map, "price")) || null,
    });
  });
}

/** Formato enviado ao banco (stock_pdf_preview / stock_pdf_import). */
export function stockPayload(
  r: StockRow,
  opts: {
    mode?: "somar" | "saldo_final" | "criar";
    localId?: string | null;
    expectedQuantity?: number | null;
  } = {},
) {
  const r2 = (c: number | null) => (c == null ? null : (c / 100).toFixed(2));
  return r.kind === "aparelho"
    ? {
        key: r.key,
        kind: "aparelho",
        model: clean(r.model),
        category: r.category,
        storage: r.storage,
        color: r.color,
        condition: r.condition,
        imei: r.imei,
        imei2: r.imei2,
        serial: r.serial,
        battery: r.battery,
        external_ref: r.externalRef,
        supplier: r.supplier,
        cost: r2(r.costCents),
        price: r2(r.priceCents),
        notes: null,
      }
    : {
        key: r.key,
        kind: "acessorio",
        name: clean(r.description),
        sku: r.sku,
        variation: r.variation,
        external_ref: r.externalRef,
        quantity: r.quantity,
        cost: r2(r.costCents),
        price: r2(r.priceCents),
        mode: opts.mode ?? null,
        local_id: opts.localId ?? null,
        expected_quantity: opts.expectedQuantity ?? null,
      };
}

/** Saldo depois da importação, para mostrar "antes → depois" na prévia. */
export function balanceAfter(
  current: number,
  pdfQty: number,
  mode: "somar" | "saldo_final",
): number {
  return mode === "somar" ? current + pdfQty : pdfQty;
}
