// Camada substituível de provedor fiscal (SOMENTE SERVIDOR). Cada provedor implementa FiscalProvider a partir da
// documentação OFICIAL dele (endpoints, autenticação, webhooks) e se registra em FISCAL_PROVIDERS.
// Nenhum provedor foi escolhido/contratado ainda: a lista está vazia e a emissão fica bloqueada com a pendência
// "escolha do provedor fiscal". Não há endpoint nem resposta inventados aqui.
import type { NfceSnapshot, ProviderNeeds } from "./fiscal";

export type ProviderState =
  "processando" | "autorizada" | "rejeitada" | "denegada" | "cancelada" | "nao_encontrada";

/** Resultado normalizado de emissão, consulta, cancelamento ou webhook. Códigos/mensagens oficiais preservados. */
export type ProviderOutcome = {
  state: ProviderState;
  code?: string | null; // cStat da Sefaz (ou código do provedor)
  message?: string | null; // xMotivo
  chave?: string | null;
  numero?: number | null;
  serie?: number | null;
  protocolo?: string | null;
  authorizedAt?: string | null;
  qrcodeUrl?: string | null;
  cancel?: {
    state: "processando" | "rejeitado" | "concluido";
    code?: string | null;
    message?: string | null;
    protocolo?: string | null;
    at?: string | null;
  } | null;
};

export class FiscalProviderError extends Error {
  /**
   * uncertain: sem resposta conclusiva (timeout, rede, 5xx) — a nota pode ter sido recebida; consultar antes de repetir.
   * permanent: recusa definitiva antes da Sefaz (dados inválidos para o provedor); não repetir automaticamente.
   */
  constructor(
    message: string,
    readonly uncertain: boolean,
    readonly permanent = false,
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

export type ProviderCredentials = {
  environment: "homologacao" | "producao";
  token: string | null;
  certificate: { pfxBase64: string; password: string } | null;
  csc: { id: string; value: string } | null;
};

export interface FiscalProvider {
  id: string;
  label: string;
  needs: ProviderNeeds;
  /** Emite com a referência única da nota (o id do documento): repetir com a mesma ref não pode gerar outra nota. */
  emit(c: ProviderCredentials, ref: string, snapshot: NfceSnapshot): Promise<ProviderOutcome>;
  consult(c: ProviderCredentials, ref: string): Promise<ProviderOutcome>;
  cancel(c: ProviderCredentials, ref: string, reason: string): Promise<ProviderOutcome>;
  /** XML autorizado e DANFE NFC-e (com QR Code) gerados pelo provedor/Sefaz — nunca um PDF montado por nós. */
  file(
    c: ProviderCredentials,
    ref: string,
    kind: "xml" | "danfe",
  ): Promise<{ bytes: Uint8Array; mime: string }>;
  webhook?: {
    /** Confere a autenticidade conforme a documentação do provedor. */
    verify(headers: Headers, rawBody: string, secret: string | null): boolean;
    parse(
      rawBody: string,
    ): Array<{ ref: string; eventId: string | null; outcome: ProviderOutcome }>;
  };
}

/** Provedores integrados. Vazio até a escolha e a implementação conforme a documentação oficial do provedor. */
export const FISCAL_PROVIDERS: Record<string, FiscalProvider> = {};

export function fiscalProvider(
  id: string | null | undefined,
  registry: Record<string, FiscalProvider> = FISCAL_PROVIDERS,
): FiscalProvider | null {
  return id ? (registry[id] ?? null) : null;
}
export function providerInfo(
  id: string | null | undefined,
): { label: string; needs: ProviderNeeds } | null {
  const p = fiscalProvider(id);
  return p ? { label: p.label, needs: p.needs } : null;
}
export function providerOptions(): Array<{ id: string; label: string }> {
  return Object.values(FISCAL_PROVIDERS).map((p) => ({ id: p.id, label: p.label }));
}
