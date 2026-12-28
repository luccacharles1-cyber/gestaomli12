// Mensalidades do Gestão (SOMENTE SERVIDOR). Nenhum provedor de cobrança foi integrado ainda: o webhook aceita eventos
// NORMALIZADOS, assinados com HMAC-SHA256 do corpo (X-MLI-Signature: sha256=<hex>, PLATFORM_PAYMENT_WEBHOOK_SECRET), como o do MDM.
// Ao escolher o provedor, escreve-se um adaptador que valida a assinatura dele, confirma o pagamento na API dele e
// converte para este formato. Sem as variáveis, o webhook responde 503 e nada é gravado.
import { z } from "zod";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const schema = z.object({
  event_id: z.string().trim().min(1).max(200),
  payment_id: z.string().trim().min(1).max(200),
  occurred_at: z.string().datetime({ offset: true }),
  status: z.enum(["pendente", "pago", "falhou", "estornado", "chargeback"]),
  /** id da loja, enviado ao provedor como referência externa */
  store_ref: z.string().uuid().optional(),
  provider_subscription_id: z.string().trim().min(1).max(200).optional(),
  amount: z.union([z.number(), z.string().regex(/^\d+(\.\d{1,2})?$/)]).pipe(z.coerce.number().min(0).max(9_999_999)).optional(),
  period_end: day.optional(),
}).refine((e) => e.store_ref || e.provider_subscription_id);
export type PlatformPaymentEvent = z.infer<typeof schema>;

export function parsePlatformEvent(body: unknown): PlatformPaymentEvent | null {
  const r = schema.safeParse(body);
  return r.success ? r.data : null;
}

export function platformPaymentConfig(env: Record<string, string | undefined>): { provider: string; secret: string } | null {
  const provider = env["PLATFORM_PAYMENT_PROVIDER"]?.trim();
  const secret = env["PLATFORM_PAYMENT_WEBHOOK_SECRET"]?.trim();
  return provider && secret && secret.length >= 32 ? { provider, secret } : null;
}
