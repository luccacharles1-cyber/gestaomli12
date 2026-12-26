// Cobrança do MDM — regras puras: mensagem de WhatsApp e sugestão de bloqueio (nunca um comando ao aparelho).
import { formatBRL } from "@/lib/money";
import { formatDate } from "@/lib/format";
import type { Installment } from "@/lib/mdm-dashboard";

export const TEMPLATE_VARS = ["nome", "loja", "parcela", "valor", "vencimento", "link"] as const;
export const DEFAULT_TEMPLATE = "Olá {nome}, tudo bem? Aqui é da {loja}. Sua parcela {parcela}, de {valor}, tem vencimento em {vencimento}.\nPague por Pix neste link: {link}\nSe já pagou, desconsidere esta mensagem.";
export const DEFAULT_BLOCK_DAYS = 2;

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
