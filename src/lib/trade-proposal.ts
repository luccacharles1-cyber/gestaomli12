import { formatCents } from "./money";
import { whatsappUrl } from "./crm";

export type TradeProposal = { used: string; offered: number; desired: string; price: number; available: boolean };

export function tradeDifference(price: number, offered: number) {
  return price - offered;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** Mensagem de WhatsApp da proposta; valores em centavos. A favor do cliente, informa só o valor. */
export function proposalText(p: TradeProposal) {
  const difference = tradeDifference(p.price, p.offered);
  const result =
    difference > 0
      ? `a diferença fica em *${formatCents(difference)}*.`
      : difference < 0
        ? `fica uma diferença de *${formatCents(-difference)} a seu favor*.`
        : "a troca fica *sem diferença de valor*.";
  const next = p.available
    ? "Quer fechar a troca assim?"
    : "Vou confirmar se temos esse aparelho disponível e te aviso por aqui.";
  return [
    "Fiz a conta da troca:",
    `O ${clean(p.desired)} está por ${formatCents(p.price)}. Com o seu ${clean(p.used)} entrando por ${formatCents(p.offered)}, ${result}`,
    next,
  ].join("\n\n");
}

export function proposalWhatsApp(text: string, phone?: string | null) {
  return `${whatsappUrl(phone) ?? "https://wa.me/"}?text=${encodeURIComponent(text)}`;
}
