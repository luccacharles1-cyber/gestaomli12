// Cobrança do MDM — regras puras: mensagem de WhatsApp e sugestão de bloqueio (nunca um comando ao aparelho).
import { formatBRL } from "@/lib/money";
import { formatDate } from "@/lib/format";
import type { Installment } from "@/lib/mdm-dashboard";

export const TEMPLATE_VARS = ["nome", "loja", "parcela", "valor", "vencimento", "link"] as const;
export const METHODS = ["pix", "cartao_credito", "cartao_debito"] as const;
export type Method = (typeof METHODS)[number];
export const METHOD_LABEL: Record<Method, string> = { pix: "Pix", cartao_credito: "Cartão de crédito", cartao_debito: "Cartão de débito" };
export type MethodRule = { enabled: boolean; template: string; days: number };

const message = (pay: string) => `Olá {nome}, tudo bem? Aqui é da {loja}. Sua parcela {parcela}, de {valor}, tem vencimento em {vencimento}.\n${pay}\nSe já pagou, desconsidere esta mensagem.`;
export const DEFAULT_RULES: Record<Method, MethodRule> = {
  pix: { enabled: true, days: 2, template: message("Pague por Pix neste link: {link}") },
  cartao_credito: { enabled: true, days: 2, template: message("Pague com cartão de crédito neste link seguro: {link}") },
  cartao_debito: { enabled: true, days: 2, template: message("Abra este link seguro e escolha cartão de débito: {link}") },
};
type Row = { method: string; enabled: boolean; message_template: string; block_suggest_days: number };
/** Regras salvas por cima dos padrões. */
export function mergeRules(rows: Row[]): Record<Method, MethodRule> {
  const r = { ...DEFAULT_RULES };
  for (const x of rows) if ((METHODS as readonly string[]).includes(x.method)) r[x.method as Method] = { enabled: x.enabled, template: x.message_template, days: x.block_suggest_days };
  return r;
}
/** Regra que vale para uma parcela: a da cobrança já gerada; sem cobrança, a primeira forma ligada. */
export const activeMethod = (rules: Record<Method, MethodRule>, charge?: { method: Method }): Method => charge?.method ?? METHODS.find((m) => rules[m].enabled) ?? "pix";

/** Preenche o modelo. Sem link de pagamento, a linha que usa {link} sai inteira. */
export function fillTemplate(template: string, i: Pick<Installment, "client_name" | "number" | "open" | "due_date">, store: string, link: string | null): string {
  const v: Record<(typeof TEMPLATE_VARS)[number], string> = {
    nome: i.client_name.trim().split(/\s+/)[0] ?? "", loja: store, parcela: `${i.number}ª`, valor: formatBRL(i.open), vencimento: formatDate(i.due_date), link: link ?? "",
  };
  return template.split("\n").filter((l) => link || !l.includes("{link}")).join("\n")
    .replace(/\{(\w+)\}/g, (all, k: string) => (k in v ? v[k as keyof typeof v] : all));
}

/** Endereço do WhatsApp com a mensagem pronta; null sem telefone válido. Quem envia é a pessoa. */
export function whatsappUrl(phone: string | null, text: string): string | null {
  const d = (phone ?? "").replace(/\D/g, "").replace(/^0+/, "");
  const n = d.length === 10 || d.length === 11 ? `55${d}` : /^55\d{10,11}$/.test(d) ? d : null;
  return n ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : null;
}

export const suggestBlock = (daysLate: number, limit: number) => daysLate >= limit;
