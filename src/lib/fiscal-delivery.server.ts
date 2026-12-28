// Envio da NFC-e autorizada ao cliente (SOMENTE SERVIDOR), por canal e com histórico próprio. Nunca chama a emissão:
// falhar no WhatsApp ou no e-mail não gera outra nota; reenviar cria outro envio do MESMO documento.
import {
  deliveryFromMessage,
  deliveryMessage,
  emailValid,
  maskRecipient,
  type DeliveryChannel,
  type DeliveryStatus,
} from "./fiscal";
import { digits } from "./mdm-dashboard";
import { normalizePhone, phoneKey } from "./whatsapp";

export interface DeliveryRepo {
  start(a: {
    docId: string;
    storeId: string;
    actor: string | null;
    channel: DeliveryChannel;
    masked: string;
    token: string;
    automatic: boolean;
  }): Promise<{ created: boolean; delivery: { id: string; status: DeliveryStatus } }>;
  apply(
    deliveryId: string,
    status: DeliveryStatus,
    messageId: string | null,
    providerMessageId: string | null,
    error: string | null,
  ): Promise<string>;
}
export type WhatsappSender = (a: {
  storeId: string;
  phone: string;
  name: string | null;
  text: string;
  template: { name: string; language: string; params: string[] } | null;
  clientToken: string;
  userId: string | null;
}) => Promise<{ messageId: string; status: string }>;
/** Nenhum serviço de e-mail está integrado ao Gestão MLI ainda: null = canal indisponível (nunca simular envio). */
export type EmailSender =
  | ((a: {
      to: string;
      subject: string;
      text: string;
      storeName: string;
    }) => Promise<{ providerMessageId: string | null }>)
  | null;

export type DeliverArgs = {
  doc: {
    id: string;
    store_id: string;
    status: string;
    environment: "homologacao" | "producao";
    total: string | number;
    sale_number: number | null;
  };
  channel: DeliveryChannel;
  recipient: string;
  clientName: string | null;
  storeName: string;
  homologRecipients: string[];
  template: { name: string; language: string } | null;
  actor: string | null;
  token: string;
  automatic: boolean;
};

export const normalizeRecipient = (channel: DeliveryChannel, v: string) =>
  channel === "email" ? v.trim().toLowerCase() : (normalizePhone(v) ?? digits(v));

export function recipientProblem(
  a: Pick<DeliverArgs, "doc" | "channel" | "recipient" | "homologRecipients" | "automatic">,
  emailReady: boolean,
): string | null {
  if (a.doc.status !== "autorizada") return "Só notas autorizadas podem ser enviadas ao cliente.";
  if (a.channel === "email" && !emailReady)
    return "Envio por e-mail indisponível: nenhum serviço de e-mail está configurado no Gestão MLI.";
  const r = normalizeRecipient(a.channel, a.recipient);
  if (a.channel === "email" ? !emailValid(r) : r.length < 12 || r.length > 13)
    return a.channel === "email"
      ? "E-mail do destinatário inválido."
      : "Telefone do destinatário inválido (DDD + número).";
  if (a.doc.environment === "homologacao") {
    if (a.automatic) return "Envio automático só para notas autorizadas em produção.";
    const allowed = a.homologRecipients
      .map((x) => normalizeRecipient(a.channel, x))
      .filter(Boolean);
    // Telefone: mesma chave do WhatsApp (55 + DDD + 8 últimos), com ou sem o nono dígito.
    const ok = allowed.some((x) => (a.channel === "email" ? x === r : phoneKey(x) === phoneKey(r)));
    if (!ok)
      return "Nota de homologação: envie só para os destinatários de teste cadastrados em Configurações > Fiscal.";
  }
  return null;
}

export async function deliverDocument(
  deps: {
    repo: DeliveryRepo;
    whatsapp: WhatsappSender;
    email: EmailSender;
    makeLink: () => Promise<string>;
  },
  a: DeliverArgs,
): Promise<{ deliveryId: string; status: DeliveryStatus; created: boolean }> {
  const problem = recipientProblem(a, deps.email != null);
  if (problem) throw new Error(problem);
  const masked = maskRecipient(a.channel, a.recipient);
  const started = await deps.repo.start({
    docId: a.doc.id,
    storeId: a.doc.store_id,
    actor: a.actor,
    channel: a.channel,
    masked,
    token: a.token,
    automatic: a.automatic,
  });
  if (!started.created)
    return { deliveryId: started.delivery.id, status: started.delivery.status, created: false };
  const id = started.delivery.id;
  try {
    const link = await deps.makeLink();
    const text = deliveryMessage({
      clientName: a.clientName,
      storeName: a.storeName,
      saleNumber: a.doc.sale_number,
      totalCents: Math.round(Number(a.doc.total) * 100),
      link,
      homologation: a.doc.environment === "homologacao",
    });
    await deps.repo.apply(id, "processando", null, null, null);
    if (a.channel === "whatsapp") {
      const first = a.clientName?.trim().split(/\s+/)[0] ?? "cliente";
      const sent = await deps.whatsapp({
        storeId: a.doc.store_id,
        phone: normalizeRecipient("whatsapp", a.recipient),
        name: a.clientName,
        text,
        // Modelo aprovado na Meta com 5 variáveis: {{1}} nome, {{2}} loja, {{3}} venda, {{4}} valor, {{5}} link.
        template: a.template
          ? {
              ...a.template,
              params: [
                first,
                a.storeName,
                a.doc.sale_number != null ? `nº ${a.doc.sale_number}` : "—",
                Number(a.doc.total).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }),
                link,
              ],
            }
          : null,
        clientToken: a.token,
        userId: a.actor,
      });
      const status = deliveryFromMessage(sent.status);
      await deps.repo.apply(id, status, sent.messageId, null, null);
      return { deliveryId: id, status, created: true };
    }
    const r = await deps.email!({
      to: normalizeRecipient("email", a.recipient),
      subject: `Nota fiscal da sua compra na ${a.storeName}`,
      text,
      storeName: a.storeName,
    });
    // E-mail: "aceito" pelo serviço; "entregue" só se o serviço confirmar depois.
    await deps.repo.apply(id, "aceito", null, r.providerMessageId, null);
    return { deliveryId: id, status: "aceito", created: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await deps.repo.apply(id, "falhou", null, null, msg.slice(0, 300));
    return { deliveryId: id, status: "falhou", created: true };
  }
}
