import type { jsPDF as PDF } from "jspdf";
import { formatCents, toCents } from "./money";
import { formatDate, todayISO } from "./format";
import {
  PURCHASE_TERM,
  RECEIPT_STORE,
  WARRANTY_TERMS,
  pickTerm,
  type WarrantyTermId,
} from "./receipt-terms";

export type ReceiptItem = {
  code: string;
  type: string;
  name: string;
  imei: string;
  condition: string;
  storage: string;
  color: string;
  serial: string;
  battery: string;
  cycles: string;
  brand: string;
  quantity: number;
  unitCents: number;
  discountCents: number;
  isPhone: boolean;
};
export type ReceiptPayment = {
  method: string;
  details: string;
  amountCents: number;
  installments: string;
};
export type TradeIn = {
  code: string;
  model: string;
  storage: string;
  color: string;
  battery: string;
  imei1: string;
  imei2: string;
  serial: string;
  condition: string;
  valueCents: number;
};
export type ReceiptClient = {
  name: string;
  phone: string;
  document: string;
  email: string;
  address: string;
  cep: string;
  city: string;
  state: string;
};
export type ReceiptDoc = {
  number: string;
  date: string;
  seller: string;
  cancelled: boolean;
  client: ReceiptClient;
  items: ReceiptItem[];
  payments: ReceiptPayment[];
  tradeIn: TradeIn | null;
  notes: string;
};
export type Logo = { data: string; width: number; height: number } | null;

const join = (parts: Array<string | null | undefined | false>) =>
  parts
    .map((p) => (p ? String(p).trim() : ""))
    .filter(Boolean)
    .join(" - ");
/** O Mercado Phone imprime apenas "R$" quando o valor é zero. */
export const receiptMoney = (cents: number) =>
  cents ? formatCents(cents).replace(/\u00a0/g, " ") : "R$";

export function itemText(i: ReceiptItem): string {
  return join([
    i.type,
    i.name,
    i.imei && `IMEI: ${i.imei}`,
    i.condition.toUpperCase(),
    i.storage,
    i.color,
    i.serial,
    i.code && `Id: ${i.code}`,
    i.battery && `Saúde bateria: ${i.battery}`,
    i.cycles && `Ciclo bateria: ${i.cycles}`,
    i.brand,
  ]);
}
export const tradeInText = (t: TradeIn) =>
  join([
    t.model,
    t.storage,
    t.color,
    t.battery && `Bateria: ${t.battery}`,
    t.imei1 && `IMEI: ${t.imei1}`,
  ]);

/** Recibo criado do zero: tudo em branco, só com a data. Não vem de venda nenhuma. */
export const blankReceipt = (date: string): ReceiptDoc => ({
  number: "",
  date,
  seller: "",
  cancelled: false,
  client: {
    name: "",
    phone: "",
    document: "",
    email: "",
    address: "",
    cep: "",
    city: "",
    state: "",
  },
  items: [],
  payments: [],
  tradeIn: null,
  notes: "",
});
export type ItemKind = "aparelho" | "acessorio";
const PHONE_FIELDS = {
  imei: "",
  condition: "",
  storage: "",
  color: "",
  serial: "",
  battery: "",
  cycles: "",
  brand: "",
};
/** Mesmo "tipo" que as vendas importadas mostram: "Celular" para aparelho, "Acessorios" para o resto. */
export function itemOfKind(i: ReceiptItem, kind: ItemKind): ReceiptItem {
  if (kind === "aparelho") return { ...i, type: "Celular", isPhone: true };
  return { ...i, ...PHONE_FIELDS, type: "Acessorios", isPhone: false };
}
export const blankItem = (kind: ItemKind): ReceiptItem =>
  itemOfKind(
    {
      code: "",
      type: "",
      name: "",
      ...PHONE_FIELDS,
      quantity: 1,
      unitCents: 0,
      discountCents: 0,
      isPhone: false,
    },
    kind,
  );

export function defaultTerm(d: ReceiptDoc): WarrantyTermId | null {
  return pickTerm(
    d.items.filter((i) => i.isPhone).map((i) => i.condition),
    !!d.tradeIn,
  );
}
export function receiptTotals(d: ReceiptDoc) {
  const unit = d.items.reduce((a, i) => a + i.unitCents * i.quantity, 0);
  const discount = d.items.reduce((a, i) => a + i.discountCents, 0);
  const paid = d.payments.reduce((a, p) => a + p.amountCents, 0) + (d.tradeIn?.valueCents ?? 0);
  return {
    quantity: d.items.reduce((a, i) => a + i.quantity, 0),
    unit,
    discount,
    total: unit - discount,
    paid,
  };
}
/** O que conferir antes de enviar. Avisa, mas não impede a emissão. */
export function receiptWarnings(d: ReceiptDoc): string[] {
  const t = receiptTotals(d);
  const phones = d.items.filter((i) => i.isPhone);
  return [
    !d.number.trim() && "Falta o número do recibo.",
    !d.client.name.trim() && "Falta o nome do cliente.",
    !d.client.document.trim() && "Falta o CPF do cliente.",
    !d.client.address.trim() && "Falta o endereço do cliente.",
    (!d.date || Number.isNaN(Date.parse(d.date))) && "Falta a data do recibo.",
    !d.items.length && "Adicione pelo menos um produto.",
    d.items.some((i) => !i.name.trim()) && "Há produto sem nome.",
    d.items.some((i) => !Number.isInteger(i.quantity) || i.quantity < 1) &&
      "Há produto com quantidade inválida.",
    d.items.some((i) => i.discountCents > i.unitCents * i.quantity) &&
      "Há produto com desconto maior que o valor.",
    !d.payments.length &&
      !d.tradeIn &&
      "Falta a forma de pagamento. Se o cliente entregou um aparelho, marque a opção em Pagamento: o termo de garantia muda.",
    (d.payments.length > 0 || d.tradeIn) &&
      t.paid !== t.total &&
      `Os pagamentos somam ${formatCents(t.paid)}, mas a venda é de ${receiptMoney(t.total)}.`,
    phones.some((i) => !i.imei.trim()) && "Há celular sem IMEI.",
    phones.some((i) => !i.condition.trim()) &&
      "Há celular sem condição (novo ou seminovo). Confira o termo escolhido.",
    new Set(phones.map((i) => /^(novo|lacrado)$/i.test(i.condition.trim()))).size > 1 &&
      "A venda mistura aparelho novo e seminovo. Confira o termo escolhido.",
    d.tradeIn &&
      (!d.tradeIn.model.trim() || !d.tradeIn.imei1.trim()) &&
      "Falta o modelo ou o IMEI do aparelho de entrada.",
    d.cancelled && "Esta venda foi cancelada.",
  ].filter((v): v is string => typeof v === "string");
}

// ---------- PDF (A4, medidas em mm tiradas do recibo do Mercado Phone) ----------
const X = 12,
  W = 186,
  BOTTOM = 285,
  PT = 0.3528;
type Cell = { text: string; bold?: boolean; align?: "left" | "center" | "right"; fill?: boolean };
type Layout = { pdf: PDF; y: number };

function room(l: Layout, h: number) {
  if (l.y + h > BOTTOM) {
    l.pdf.addPage();
    l.y = 12;
  }
}
function row(l: Layout, widths: number[], cells: Cell[], size = 8) {
  const { pdf } = l;
  const lh = size * PT * 1.18;
  const lines = cells.map((c, i) => {
    pdf.setFont("helvetica", c.bold ? "bold" : "normal").setFontSize(size);
    return pdf.splitTextToSize(c.text || " ", widths[i]! - 1.2) as string[];
  });
  const h = Math.max(...lines.map((v) => v.length)) * lh + 1.7;
  room(l, h);
  let x = X;
  cells.forEach((c, i) => {
    const w = widths[i]!;
    pdf.setDrawColor(90).setLineWidth(0.15);
    if (c.fill) pdf.setFillColor(234, 239, 239).rect(x, l.y, w, h, "FD");
    else pdf.rect(x, l.y, w, h, "S");
    pdf.setFont("helvetica", c.bold ? "bold" : "normal").setFontSize(size);
    const tx = c.align === "center" ? x + w / 2 : c.align === "right" ? x + w - 0.6 : x + 0.6;
    const top = l.y + (h - lines[i]!.length * lh) / 2 + size * PT * 0.88;
    lines[i]!.forEach((t, n) => pdf.text(t, tx, top + n * lh, { align: c.align ?? "left" }));
    x += w;
  });
  l.y += h;
}
const head = (labels: string[]): Cell[] =>
  labels.map((text) => ({ text, bold: true, align: "center", fill: true }));
function title(l: Layout, text: string, gap = 6) {
  room(l, gap + 14);
  l.y += gap;
  l.pdf.setFont("helvetica", "bold").setFontSize(8).text(text, X, l.y);
  l.y += 0.8;
}
function top(
  l: Layout,
  heading: string,
  columns: Array<[string, number]>,
  logo: Logo,
  right: Array<[string, string]>,
) {
  const { pdf } = l;
  row(l, [W], [{ text: heading, bold: true }]);
  row(
    l,
    columns.map((c) => c[1]),
    columns.map((c) => ({ text: c[0], bold: true })),
  );
  l.y += 2.4;
  pdf
    .setDrawColor(0)
    .setLineWidth(0.25)
    .setLineDashPattern([0.9, 0.6], 0)
    .line(X, l.y, X + W, l.y)
    .setLineDashPattern([], 0);
  l.y += 2.6;
  const h = logo ? 24.5 : 19;
  const widths = logo ? [48.2, 90.6, 47.2] : [0, 122.4, 63.6];
  pdf.setDrawColor(90).setLineWidth(0.3);
  let x = X;
  for (const w of widths) {
    if (w) pdf.rect(x, l.y, w, h, "S");
    x += w;
  }
  if (logo) {
    const k = Math.min(20 / logo.width, 18 / logo.height);
    pdf.addImage(
      logo.data,
      "PNG",
      X + (widths[0]! - logo.width * k) / 2,
      l.y + (h - logo.height * k) / 2,
      logo.width * k,
      logo.height * k,
    );
  }
  const lineAt = (parts: Array<[string, boolean]>, cx: number, y: number) => {
    pdf.setFontSize(8);
    const measured = parts.map(([t, b]) => {
      pdf.setFont("helvetica", b ? "bold" : "normal");
      return pdf.getTextWidth(t);
    });
    let at = cx - measured.reduce((a, b) => a + b, 0) / 2;
    parts.forEach(([t, b], i) => {
      pdf.setFont("helvetica", b ? "bold" : "normal").text(t, at, y);
      at += measured[i]!;
    });
  };
  const mid = X + widths[0]! + widths[1]! / 2,
    side = X + widths[0]! + widths[1]! + widths[2]! / 2;
  const start = l.y + h / 2 - 4.6;
  lineAt([[RECEIPT_STORE.name, false]], mid, start);
  lineAt([[RECEIPT_STORE.address, false]], mid, start + 3.4);
  lineAt(
    [
      ["CNPJ: ", true],
      [RECEIPT_STORE.document, false],
    ],
    mid,
    start + 6.8,
  );
  lineAt(
    [
      ["Telefone: ", true],
      [RECEIPT_STORE.phone, false],
    ],
    mid,
    start + 11,
  );
  right.forEach(([b, n], i) =>
    lineAt(
      [
        [b, true],
        [n, false],
      ],
      side,
      start + 0.6 + i * 3.6,
    ),
  );
  l.y += h + 2;
}
function paragraphs(
  l: Layout,
  list: string[],
  font: "helvetica" | "times",
  size: number,
  align: "left" | "center",
  tail = 0,
) {
  const { pdf } = l;
  const lh = size * PT * 1.18;
  list.forEach((p, i) => {
    const heading = p === p.toUpperCase() && !p.startsWith("_");
    pdf.setFont(font, "normal").setFontSize(size);
    const lines = pdf.splitTextToSize(p, W) as string[];
    if (heading && i > 0) l.y += 2.5;
    // Título nunca fica sozinho no fim da página.
    room(l, Math.min(lines.length, 3) * lh + (heading ? lh * 4 : 0));
    // As assinaturas ficam sempre na mesma página das últimas cláusulas.
    const last =
      i >= list.length - 3
        ? list
            .slice(i)
            .reduce((a, q) => a + ((pdf.splitTextToSize(q, W) as string[]).length + 0.8) * lh, 0)
        : 0;
    if (tail && last) room(l, last + tail);
    for (const t of lines) {
      room(l, lh);
      pdf.setFont(font, "normal").setFontSize(size);
      pdf.text(t, align === "center" ? X + W / 2 : X, l.y + size * PT * 0.88, { align });
      l.y += lh;
    }
    l.y += lh * 0.8;
  });
}
function signatures(l: Layout, left: string) {
  const { pdf } = l;
  room(l, 30);
  l.y += 13;
  pdf
    .setDrawColor(0)
    .setLineWidth(0.25)
    .line(X, l.y, X + 86.3, l.y)
    .line(X + 93.2, l.y, X + W, l.y);
  pdf.setFont("helvetica", "normal").setFontSize(8);
  pdf.text(left, X + 43.1, l.y + 6, { align: "center", maxWidth: 84 });
  pdf.text(RECEIPT_STORE.name, X + 139.6, l.y + 6, { align: "center" });
  pdf
    .setFont("times", "normal")
    .text("OBRIGADO PELA PREFERÊNCIA.", X + W / 2, l.y + 12, { align: "center" });
  l.y += 14;
}
async function start(name: string): Promise<Layout> {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  pdf.setProperties({ title: name, author: RECEIPT_STORE.name });
  return { pdf, y: 12 };
}

export async function saleReceiptPdf(
  d: ReceiptDoc,
  termId: WarrantyTermId | null,
  logo: Logo,
): Promise<PDF> {
  const l = await start(`Recibo da venda ${d.number}`);
  const term = termId ? WARRANTY_TERMS[termId] : null;
  // Sem termo o recibo original também sai sem logo.
  top(
    l,
    `RECIBO DE ${RECEIPT_STORE.name} OS PRODUTOS E/OU SERVIÇOS CONSTANTES NO PEDIDO`,
    [
      ["Data de recebimento", 55.6],
      ["Identificação e assinatura do recebedor", 84],
      [`Recibo da venda: ${d.number}`, 46.4],
    ],
    term ? logo : null,
    [
      [formatDate(d.date), ""],
      ["VENDEDOR: ", d.seller],
      ["RECIBO DA VENDA:", ""],
      ["", d.number],
    ],
  );
  if (d.cancelled) {
    title(l, "VENDA CANCELADA", 5);
  }
  const c = d.client,
    cols = [80.2, 43.8, 35.3, 26.7];
  title(l, "DESTINATÁRIO/REMETENTE");
  row(l, cols, head(["Nome/Razão social", "Telefone", "CPF", "E-mail"]));
  row(
    l,
    cols,
    [c.name, c.phone, c.document, c.email].map((text) => ({ text })),
  );
  row(l, cols, head(["Endereço", "CEP", "Cidade", "Estado"]));
  row(
    l,
    cols,
    [c.address, c.cep, c.city, c.state].map((text) => ({ text })),
  );

  const t = receiptTotals(d),
    prod = [14, 88, 8.8, 26.7, 26.7, 21.8];
  title(l, "DADOS DO PRODUTO", 8);
  row(l, prod, head(["Cód", "Produto", "Qtd", "Valor Unitário", "Desconto", "Valor Total"]));
  const money = (cents: number): Cell => ({ text: receiptMoney(cents), align: "right" });
  for (const i of d.items)
    row(l, prod, [
      { text: i.code, align: "center" },
      { text: itemText(i) },
      { text: String(i.quantity), align: "right" },
      money(i.unitCents),
      money(i.discountCents),
      money(i.unitCents * i.quantity - i.discountCents),
    ]);
  row(
    l,
    [102, ...prod.slice(2)],
    [
      { text: "Total", bold: true, align: "right" },
      { text: String(t.quantity), align: "right" },
      money(t.unit),
      money(t.discount),
      money(t.total),
    ],
  );

  const pay = [61.8, 57.5, 50.9, 15.8];
  title(l, "PAGAMENTO", 8);
  row(l, pay, head(["Forma de Pagamento", "Detalhes", "Valor Pago", "Parcelas"]));
  const rows = [
    ...d.payments,
    ...(d.tradeIn
      ? [
          {
            method: "APARELHO",
            details: tradeInText(d.tradeIn),
            amountCents: d.tradeIn.valueCents,
            installments: "",
          },
        ]
      : []),
  ];
  for (const p of rows)
    row(l, pay, [
      { text: p.method.toUpperCase() },
      { text: p.details },
      money(p.amountCents),
      { text: p.installments, align: "center" },
    ]);
  row(
    l,
    [119.3, 50.9, 15.8],
    [{ text: "Total", bold: true, align: "right" }, money(t.paid), { text: "" }],
  );

  title(l, "OBSERVAÇÃO", 4);
  if (d.notes.trim()) {
    l.y += 2;
    paragraphs(l, d.notes.split("\n").filter(Boolean), "helvetica", 8, "left");
  }
  title(l, "DADOS ADICIONAIS", 6);
  if (term) {
    l.y += 4;
    paragraphs(l, term.paragraphs, term.font, term.size, term.align, 30);
  }
  signatures(l, c.name);
  return l.pdf;
}

export async function purchaseTermPdf(d: ReceiptDoc, logo: Logo, today = todayISO()): Promise<PDF> {
  const t = d.tradeIn;
  if (!t) throw new Error("Esta venda não tem aparelho de entrada.");
  const l = await start(`Termo de compra ${d.number}`);
  // O original imprime "TRANFERÊNCIA" neste título; aqui sai com a grafia correta.
  top(
    l,
    "TERMO DE TRANSFERÊNCIA DE PROPRIEDADE DE APARELHO",
    [
      ["Data de recebimento", 92.9],
      ["Identificação e assinatura do recebedor", 93.1],
    ],
    logo,
    [
      [formatDate(d.date), ""],
      ["Recibo de Compra", ""],
      ["Código interno:", ""],
      ["", t.code || d.number],
    ],
  );
  const c = d.client,
    cols = [56.6, 24.1, 24.4, 24.1, 56.8];
  title(l, "VENDEDOR");
  row(l, cols, head(["Nome/Razão social", "CPF/CNPJ", "Telefone", "E-mail", "Endereço"]));
  const place = [c.city, c.state].filter(Boolean).join(" - ");
  row(
    l,
    cols,
    [
      c.name,
      c.document,
      c.phone,
      c.email,
      [c.address, place, c.cep && `CEP: ${c.cep}`].filter(Boolean).join(" | "),
    ].map((text) => ({ text })),
  );
  const prod = [15.4, 154.9, 15.7];
  title(l, "DADOS DO PRODUTO", 8);
  row(l, prod, head(["Cód", "Produto", "Qtd"]));
  row(l, prod, [
    { text: t.code, align: "center" },
    {
      text: join([
        t.model,
        t.color,
        t.storage,
        t.imei1,
        t.imei2,
        t.serial,
        t.condition.toUpperCase(),
      ]),
    },
    { text: "1", align: "right" },
  ]);
  title(l, "OBSERVAÇÃO", 4);
  title(l, "TERMO DE TRANSFERÊNCIA DE PROPRIEDADE DO APARELHO", 7);
  l.y += 4;
  paragraphs(
    l,
    PURCHASE_TERM.map((p) => p.replace("[data_atual]", formatDate(today))),
    "helvetica",
    11.5,
    "left",
    30,
  );
  signatures(l, c.name);
  return l.pdf;
}
