import type { jsPDF as PDF } from "jspdf";
import type { Store } from "./store-context";
import { formatCents } from "./money";
import { formatDate, todayISO } from "./format";
import {
  itemText,
  receiptTotals,
  tradeInText,
  type Logo,
  type ReceiptDoc,
} from "./receipt-document";
import { formatCpfCnpj, formatPhone } from "./receipt-source";

/** Recibos criados pela loja: texto livre em contract_templates (RLS por loja), separados dos contratos pelo tipo. */
export const CUSTOM_RECEIPT_TYPE = "recibo_personalizado";
export const RECEIPT_NAME_MAX = 80;
export const RECEIPT_BODY_MAX = 20000;

/** Campos preenchidos com os dados da venda. */
export const RECEIPT_FIELDS: Array<{ group: string; fields: Array<[key: string, label: string]> }> =
  [
    {
      group: "Loja",
      fields: [
        ["loja.nome", "Nome da loja"],
        ["loja.razao_social", "Razão social"],
        ["loja.documento", "CNPJ da loja"],
        ["loja.telefone", "Telefone da loja"],
        ["loja.email", "E-mail da loja"],
        ["loja.endereco", "Endereço da loja"],
      ],
    },
    {
      group: "Cliente",
      fields: [
        ["cliente.nome", "Nome"],
        ["cliente.documento", "CPF"],
        ["cliente.telefone", "WhatsApp"],
        ["cliente.email", "E-mail"],
        ["cliente.endereco", "Endereço"],
      ],
    },
    {
      group: "Venda",
      fields: [
        ["venda.numero", "Número do recibo"],
        ["venda.data", "Data da venda"],
        ["venda.itens", "Lista de produtos"],
        ["venda.pagamentos", "Formas de pagamento"],
        ["venda.desconto", "Desconto"],
        ["venda.total", "Total"],
        ["data_emissao", "Data de hoje"],
      ],
    },
    {
      group: "Aparelho vendido",
      fields: [
        ["aparelho.modelo", "Modelo"],
        ["aparelho.imei", "IMEI"],
        ["aparelho.serie", "Número de série"],
        ["aparelho.condicao", "Condição"],
        ["aparelho.bateria", "Saúde da bateria"],
      ],
    },
    {
      group: "Aparelho de entrada",
      fields: [
        ["entrada.modelo", "Modelo"],
        ["entrada.imei", "IMEI"],
        ["entrada.valor", "Valor"],
      ],
    },
  ];
/** Partes visuais, cada uma em sua própria linha. */
export const RECEIPT_BLOCKS: Array<[text: string, label: string]> = [
  ["{{logo}}", "Logo da loja"],
  ["# ", "Título"],
  ["---", "Linha divisória"],
  ["{{assinaturas}}", "Assinaturas"],
];

export const EXAMPLE_RECEIPT = `{{logo}}
# RECIBO DE VENDA Nº {{venda.numero}}

{{loja.nome}} - CNPJ {{loja.documento}}
{{loja.endereco}} - {{loja.telefone}}
---
Cliente: {{cliente.nome}}
CPF: {{cliente.documento}}
WhatsApp: {{cliente.telefone}}
Data da venda: {{venda.data}}

# PRODUTOS
{{venda.itens}}

# PAGAMENTO
{{venda.pagamentos}}
Total: {{venda.total}}

# CONDIÇÕES
Escreva aqui a garantia e as regras da sua loja.

Este recibo não substitui a nota fiscal.

{{assinaturas}}`;

const LABELS = new Map(
  RECEIPT_FIELDS.flatMap((g) =>
    g.fields.map(
      ([k, l]) =>
        [
          k,
          g.group === "Loja" || g.group === "Venda" ? l : `${l} (${g.group.toLowerCase()})`,
        ] as const,
    ),
  ),
);
const BLOCK_TAGS = new Set(["logo", "assinaturas"]);
const TAG = /\{\{\s*([^{}]*?)\s*\}\}/g;
export const BLANK = "________________";

/** Campos escritos no texto que o sistema não conhece (erro de digitação). */
export const unknownFields = (body: string) => [
  ...new Set(
    [...body.matchAll(TAG)].map((m) => m[1]!).filter((k) => !LABELS.has(k) && !BLOCK_TAGS.has(k)),
  ),
];

const METHOD: Record<string, string> = {
  PIX: "Pix",
  DINHEIRO: "Dinheiro",
  "CARTAO DE CREDITO": "Cartão de crédito",
  "CARTAO DE DEBITO": "Cartão de débito",
  CREDIARIO: "Crediário",
  OUTRO: "Outro",
};
const brl = (cents: number) => formatCents(cents).replace(/\u00a0/g, " ");

export function receiptValues(
  d: ReceiptDoc,
  store: Pick<Store, "name" | "legal_name" | "document" | "phone" | "email" | "address">,
  today = todayISO(),
): Record<string, string> {
  const phone = d.items.find((i) => i.isPhone),
    t = receiptTotals(d);
  const payments = [
    ...d.payments.map(
      (p) =>
        `${METHOD[p.method] ?? p.method}${p.installments && p.installments !== "1" ? ` em ${p.installments}x` : ""}: ${brl(p.amountCents)}`,
    ),
    ...(d.tradeIn
      ? [`Aparelho de entrada (${tradeInText(d.tradeIn)}): ${brl(d.tradeIn.valueCents)}`]
      : []),
  ];
  return {
    "loja.nome": store.name,
    "loja.razao_social": store.legal_name ?? "",
    "loja.documento": formatCpfCnpj(store.document),
    "loja.telefone": formatPhone(store.phone),
    "loja.email": store.email ?? "",
    "loja.endereco": store.address ?? "",
    "cliente.nome": d.client.name,
    "cliente.documento": d.client.document,
    "cliente.telefone": d.client.phone,
    "cliente.email": d.client.email,
    "cliente.endereco": d.client.address,
    "venda.numero": d.number,
    "venda.data": formatDate(d.date),
    "venda.itens": d.items
      .map((i) => `${i.quantity}x ${itemText(i)}: ${brl(i.unitCents * i.quantity)}`)
      .join("\n"),
    "venda.pagamentos": payments.join("\n"),
    "venda.desconto": brl(t.discount),
    "venda.total": brl(t.total),
    data_emissao: formatDate(today),
    "aparelho.modelo": phone
      ? [phone.name, phone.storage, phone.color].filter(Boolean).join(" ")
      : "",
    "aparelho.imei": phone?.imei ?? "",
    "aparelho.serie": phone?.serial ?? "",
    "aparelho.condicao": phone?.condition
      ? /^(novo|lacrado)$/i.test(phone.condition)
        ? "Novo"
        : "Seminovo"
      : "",
    "aparelho.bateria": phone?.battery ? `${phone.battery}%` : "",
    "entrada.modelo": d.tradeIn
      ? [d.tradeIn.model, d.tradeIn.storage, d.tradeIn.color].filter(Boolean).join(" ")
      : "",
    "entrada.imei": d.tradeIn?.imei1 ?? "",
    "entrada.valor": d.tradeIn ? brl(d.tradeIn.valueCents) : "",
  };
}

/** Troca os campos pelos dados em uma única passada: o conteúdo de um dado nunca vira campo. */
export function fillReceipt(
  body: string,
  values: Record<string, string>,
): { text: string; missing: string[] } {
  const missing = new Set<string>();
  const text = body.replace(TAG, (tag, key: string) => {
    if (!LABELS.has(key)) return tag;
    // Quebra de linha só é válida nas listas; assim um dado não cria título nem assinatura.
    const raw = (values[key] ?? "").trim(),
      value = key === "venda.itens" || key === "venda.pagamentos" ? raw : raw.replace(/\s+/g, " ");
    if (value) return value;
    missing.add(LABELS.get(key)!);
    return BLANK;
  });
  return { text, missing: [...missing] };
}

export type ReceiptBlock =
  | { kind: "heading"; text: string }
  | { kind: "text"; text: string }
  | { kind: "gap" }
  | { kind: "rule" }
  | { kind: "logo" }
  | { kind: "signatures" };
export function parseReceipt(text: string): ReceiptBlock[] {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "    ")
    .trim()
    .split("\n")
    .map((line): ReceiptBlock => {
      const s = line.trim();
      if (!s) return { kind: "gap" };
      if (/^-{3,}$/.test(s)) return { kind: "rule" };
      if (/^\{\{\s*logo\s*\}\}$/.test(s)) return { kind: "logo" };
      if (/^\{\{\s*assinaturas\s*\}\}$/.test(s)) return { kind: "signatures" };
      if (/^#+\s/.test(s)) return { kind: "heading", text: s.replace(/^#+\s+/, "") };
      return { kind: "text", text: line.trimEnd() };
    });
}

// As fontes padrão do PDF só têm os caracteres do Windows-1252 (sem emojis).
const UNSUPPORTED = /[^\n\r\t\x20-\x7e\u00a0-\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/gu;
export const unsupportedChars = (text: string) =>
  [...new Set(text.match(UNSUPPORTED) ?? [])].filter((c) => c !== "\ufe0f" && c !== "\u200d");

export async function customReceiptPdf(
  text: string,
  names: { store: string; client: string },
  logo: Logo,
  title = "Recibo",
): Promise<PDF> {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  pdf.setProperties({ title, author: names.store });
  const X = 18,
    W = 174,
    BOTTOM = 280,
    LH = 5;
  let y = 18;
  const room = (h: number) => {
    if (y + h > BOTTOM) {
      pdf.addPage();
      y = 18;
    }
  };
  const blocks = parseReceipt(text.replace(UNSUPPORTED, ""));
  blocks.forEach((b, n) => {
    if (b.kind === "gap") {
      if (y > 18) y += 3;
      return;
    }
    if (b.kind === "rule") {
      room(5);
      pdf
        .setDrawColor(120)
        .setLineWidth(0.25)
        .line(X, y + 1.5, X + W, y + 1.5);
      y += 5;
      return;
    }
    if (b.kind === "logo") {
      if (!logo) return;
      const k = Math.min(45 / logo.width, 22 / logo.height),
        h = logo.height * k;
      room(h + 5);
      pdf.addImage(logo.data, "PNG", X + (W - logo.width * k) / 2, y, logo.width * k, h);
      y += h + 5;
      return;
    }
    if (b.kind === "signatures") {
      room(26);
      y += 16;
      pdf
        .setDrawColor(0)
        .setLineWidth(0.25)
        .line(X, y, X + 80, y)
        .line(X + 94, y, X + W, y);
      pdf.setFont("helvetica", "normal").setFontSize(9);
      pdf.text(names.client.replace(UNSUPPORTED, "") || "Cliente", X + 40, y + 5, {
        align: "center",
        maxWidth: 78,
      });
      pdf.text(names.store.replace(UNSUPPORTED, ""), X + 134, y + 5, {
        align: "center",
        maxWidth: 78,
      });
      y += 12;
      return;
    }
    const heading = b.kind === "heading";
    pdf.setFont("helvetica", heading ? "bold" : "normal").setFontSize(heading ? 12 : 10);
    const lines = pdf.splitTextToSize(b.text, W) as string[];
    // Título acompanha o texto seguinte, e o último parágrafo acompanha as assinaturas.
    const next = blocks.slice(n + 1).find((v) => v.kind !== "gap");
    room(
      lines.length * LH > 60
        ? LH * 3
        : lines.length * LH + (heading ? LH * 2 : next?.kind === "signatures" ? 32 : 0),
    );
    for (const line of lines) {
      room(LH);
      pdf.setFont("helvetica", heading ? "bold" : "normal").setFontSize(heading ? 12 : 10);
      pdf.text(line, heading ? X + W / 2 : X, y + 3.6, { align: heading ? "center" : "left" });
      y += LH;
    }
    if (heading) y += 1.5;
  });
  return pdf;
}
