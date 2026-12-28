import { publicOrigin } from "./invite-link";

// "Indique e ganhe": link, mensagem e o comprovante da visita guardado no navegador. O comprovante é assinado pelo banco
// (referral_visit) e conferido de novo em create_store: mudar o valor aqui só faz a indicação ser ignorada.

const KEY = "mli.referral";
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const browser = (): Store | null => { try { return window.localStorage; } catch { return null; } };

/** Comprovante guardado e ainda dentro dos 30 dias. */
export function storedReferral(s: Store | null = browser(), now = Date.now()): string | null {
  try {
    const v = JSON.parse(s?.getItem(KEY) ?? "null") as { token?: unknown; expires_at?: unknown } | null;
    if (!v || typeof v.token !== "string" || typeof v.expires_at !== "string") return null;
    return Date.parse(v.expires_at) > now ? v.token : null;
  } catch { return null; }
}
/** Vale a primeira indicação: uma visita posterior por outro link não substitui a que ainda está no prazo. */
export function keepReferral(v: { token: string; expires_at: string }, s: Store | null = browser(), now = Date.now()): void {
  if (storedReferral(s, now)) return;
  try { s?.setItem(KEY, JSON.stringify(v)); } catch { /* sem armazenamento: o cadastro segue sem indicação */ }
}
export function clearReferral(s: Store | null = browser()): void {
  try { s?.removeItem(KEY); } catch { /* nada a limpar */ }
}

export const referralLink = (code: string, origin: string, published?: string) => `${publicOrigin(origin, published)}/cadastro?ref=${encodeURIComponent(code)}`;
export const shareText = (link: string) => `Conheça o Gestão MLI e organize sua loja em um só lugar. Cadastre sua empresa pelo meu link: ${link}`;
export const whatsappShareUrl = (link: string) => `https://wa.me/?text=${encodeURIComponent(shareText(link))}`;

export type ReferralStatus = "aguardando_pagamento" | "pagamento_confirmado" | "invalida";
export type RewardStatus = "disponivel" | "processando" | "ativa" | "expirada" | "em_analise" | "revogada" | "falha_ativacao";
export const REFERRAL_LABEL: Record<ReferralStatus, string> = {
  aguardando_pagamento: "Aguardando pagamento",
  pagamento_confirmado: "Pagamento confirmado",
  invalida: "Não válida",
};
export const REWARD_LABEL: Record<RewardStatus, string> = {
  disponivel: "Disponível para ativação",
  processando: "Ativação em processamento",
  ativa: "Ativa",
  expirada: "Expirada",
  em_analise: "Em análise",
  revogada: "Revogada",
  falha_ativacao: "Falha na ativação",
};
export const REWARD_TONE: Record<RewardStatus, string> = {
  disponivel: "border-gold/60 text-foreground bg-gold-soft",
  processando: "border-border text-foreground bg-muted",
  ativa: "border-success/50 text-success",
  expirada: "text-muted-foreground",
  em_analise: "border-warning/60 text-foreground bg-warning/15",
  revogada: "text-muted-foreground",
  falha_ativacao: "border-destructive/60 text-destructive",
};
export const ISSUE_LABEL: Record<string, string> = {
  sem_regra: "Pago, mas não há planos elegíveis configurados",
  plano_nao_elegivel: "Plano pago não é elegível",
  valor_invalido: "Pagamento sem valor",
  mesma_empresa: "Mesma empresa ou mesmo proprietário da loja indicadora",
  empresa_ja_cadastrada: "Empresa já tinha outra loja no Gestão",
  erro_concessao: "Falha ao conceder: reprocesse",
};
export const REVIEW_LABEL: Record<string, string> = {
  sem_documento: "Loja indicada sem CNPJ/CPF válido: não dá para conferir duplicidade",
  valor_divergente: "Valor pago menor que o contratado",
  estorno: "Pagamento estornado",
  chargeback: "Chargeback do pagamento",
};
