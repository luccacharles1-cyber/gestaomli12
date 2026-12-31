// MDM (gerenciamento de dispositivos) vendido no Gestão MLI — regras puras usadas pelas telas.
// O banco (0053) é quem decide; aqui só ficam rótulos, cálculos de capacidade e a prévia de mudança.

export type MdmSettings = {
  headline: string | null;
  intro: string | null;
  benefits: string[];
  terms_text: string | null;
  terms_version: string | null;
  support_label: string | null;
  support_url: string | null;
  activation_guide: string | null;
  provider_name: string | null;
  provider_resale_confirmed: boolean;
  change_rule: string;
  cancel_notice_days: number;
  card_fee_pct?: number | string;
  card_max_installments?: number;
  updated_at: string;
};
export type MdmPlan = {
  id: string;
  name: string;
  device_limit: number | null;
  monthly_price: number | string | null;
  description: string | null;
  benefits: string[];
  is_custom: boolean;
  recommended: boolean;
  active: boolean;
  sort: number;
  /** Pacote com pagamento único (0063): meses de validade; monthly_price é o total. null = plano mensal. */
  term_months?: number | null;
};
export type MdmStatus =
  | "iniciada"
  | "solicitada"
  | "aguardando_pagamento"
  | "aguardando_ativacao"
  | "ativa"
  | "cancelamento_solicitado"
  | "cancelada"
  | "recusada";
export type MdmPaymentStatus = "a_combinar" | "pendente" | "pago" | "falhou" | "estornado";
export type MdmSubscription = {
  id: string;
  store_id: string;
  plan_id: string | null;
  plan_name: string;
  device_limit: number;
  monthly_price: number | string;
  term_months?: number | null;
  pay_method?: "pix" | "cartao" | null;
  status: MdmStatus;
  payment_mode: "manual" | "provedor";
  payment_status: MdmPaymentStatus;
  payment_updated_at: string | null;
  terms_version: string | null;
  terms_accepted_at: string | null;
  contact: Record<string, string>;
  provider_org_id: string | null;
  provider_customer_id: string | null;
  provider_subscription_id: string | null;
  devices_enrolled: number | null;
  devices_source: "fornecedor" | "administrador" | null;
  devices_synced_at: string | null;
  next_charge_date: string | null;
  activated_at: string | null;
  cancel_requested_at: string | null;
  cancel_effective_date: string | null;
  canceled_at: string | null;
  status_note: string | null;
  created_at: string;
};
export type MdmRequestKind = "contratacao" | "proposta" | "aumento" | "reducao" | "cancelamento";
export type MdmRequest = {
  id: string;
  store_id: string;
  subscription_id: string | null;
  kind: MdmRequestKind;
  status: "aberta" | "concluida" | "recusada" | "retirada";
  from_limit: number | null;
  from_price: number | string | null;
  to_plan_name: string | null;
  to_limit: number | null;
  to_price: number | string | null;
  desired_devices: number | null;
  message: string | null;
  effective_note: string | null;
  created_at: string;
  resolved_at: string | null;
  resolution_note: string | null;
};
export type MdmPayment = {
  id: string;
  subscription_id: string;
  source: "provedor" | "manual";
  amount: number | string | null;
  status: "pendente" | "pago" | "falhou" | "estornado" | "cancelado";
  period_end: string | null;
  due_date?: string | null;
  receipt_url?: string | null;
  note?: string | null;
  paid_at: string | null;
  created_at: string;
};

export const STATUS_LABEL: Record<MdmStatus, string> = {
  iniciada: "Contratação pendente",
  solicitada: "Solicitação recebida",
  aguardando_pagamento: "Aguardando pagamento",
  aguardando_ativacao: "Aguardando ativação",
  ativa: "Ativa",
  cancelamento_solicitado: "Cancelamento solicitado",
  cancelada: "Cancelada",
  recusada: "Não aprovada",
};
export const PAYMENT_LABEL: Record<MdmPaymentStatus, string> = {
  a_combinar: "A combinar com a equipe",
  pendente: "Pendente",
  pago: "Confirmado",
  falhou: "Não aprovado",
  estornado: "Estornado",
};
export const REQUEST_LABEL: Record<MdmRequestKind, string> = {
  contratacao: "Contratação",
  proposta: "Proposta personalizada",
  aumento: "Aumento de capacidade",
  reducao: "Redução de capacidade",
  cancelamento: "Cancelamento",
};
export const REQUEST_STATUS_LABEL = {
  aberta: "Em análise",
  concluida: "Concluída",
  recusada: "Recusada",
  retirada: "Retirada",
} as const;

/** Assinatura que ainda conta como "em andamento" (o banco aceita só uma por loja). */
export const isOpen = (s: Pick<MdmSubscription, "status">) =>
  s.status !== "cancelada" && s.status !== "recusada";

/** Plano que pode ser contratado direto: capacidade e mensalidade cadastradas, não personalizado. */
export const isContractable = (p: MdmPlan) =>
  !p.is_custom && p.term_months == null && (p.device_limit ?? 0) > 0 && Number(p.monthly_price) > 0;

/** Planos que aparecem para o lojista: ativos (contratáveis ou "consultar valor"), na ordem do administrador,
 *  depois por capacidade; sem capacidade por último. */
export function visiblePlans(plans: MdmPlan[]): MdmPlan[] {
  return plans
    .filter((p) => p.active && (p.is_custom || p.term_months != null || isContractable(p)))
    .sort(
      (a, b) =>
        a.sort - b.sort ||
        (a.device_limit ?? Infinity) - (b.device_limit ?? Infinity) ||
        Number(a.is_custom) - Number(b.is_custom),
    );
}

/** Mensalidade ÷ capacidade, em centavos (arredondado). null sem preço ou sem capacidade. */
export function pricePerDeviceCents(
  p: Pick<MdmPlan, "monthly_price" | "device_limit">,
): number | null {
  const cents = Math.round(Number(p.monthly_price) * 100);
  if (!p.device_limit || p.device_limit <= 0 || !(cents > 0)) return null;
  return Math.round(cents / p.device_limit);
}

/** Termos prontos para aceite (texto e versão publicados). Sem isso, não há contratação, só proposta. */
export const termsReady = (
  s: Pick<MdmSettings, "terms_text" | "terms_version"> | null | undefined,
) => !!s?.terms_text?.trim() && !!s?.terms_version?.trim();

export type Capacity =
  | { known: false; limit: number }
  | {
      known: true;
      limit: number;
      used: number;
      free: number;
      over: boolean;
      pct: number;
      source: "fornecedor" | "administrador" | null;
      at: string | null;
    };

/** Capacidade: sem número confiável, não inventa ("Aguardando sincronização"). */
export function capacity(
  s: Pick<
    MdmSubscription,
    "device_limit" | "devices_enrolled" | "devices_source" | "devices_synced_at"
  >,
): Capacity {
  if (s.devices_enrolled == null) return { known: false, limit: s.device_limit };
  const used = s.devices_enrolled;
  return {
    known: true,
    limit: s.device_limit,
    used,
    free: Math.max(0, s.device_limit - used),
    over: used > s.device_limit,
    pct: s.device_limit > 0 ? Math.min(100, Math.round((used / s.device_limit) * 100)) : 0,
    source: s.devices_source,
    at: s.devices_synced_at,
  };
}

export type ChangePreview =
  | { ok: false; reason: string }
  | {
      ok: true;
      kind: "aumento" | "reducao";
      fromLimit: number;
      toLimit: number;
      fromPrice: number;
      toPrice: number;
      diff: number;
      warning: string | null;
    };

/** Prévia da mudança de plano, com as mesmas recusas do banco (mdm_request_change). */
export function changePreview(
  sub: Pick<MdmSubscription, "status" | "device_limit" | "monthly_price" | "devices_enrolled">,
  plan: MdmPlan,
): ChangePreview {
  if (sub.status !== "ativa")
    return { ok: false, reason: "A mudança de plano só pode ser pedida com a assinatura ativa." };
  if (!plan.active || plan.is_custom || plan.device_limit == null || plan.monthly_price == null)
    return { ok: false, reason: "Plano indisponível." };
  if (plan.device_limit === sub.device_limit)
    return { ok: false, reason: "Este plano tem a mesma capacidade do atual." };
  const kind = plan.device_limit > sub.device_limit ? "aumento" : "reducao";
  if (
    kind === "reducao" &&
    sub.devices_enrolled != null &&
    sub.devices_enrolled > plan.device_limit
  )
    return {
      ok: false,
      reason: `Há ${sub.devices_enrolled} aparelhos vinculados, acima do limite de ${plan.device_limit} do novo plano. Desvincule aparelhos antes de reduzir.`,
    };
  const fromPrice = Number(sub.monthly_price),
    toPrice = Number(plan.monthly_price);
  return {
    ok: true,
    kind,
    fromLimit: sub.device_limit,
    toLimit: plan.device_limit,
    fromPrice,
    toPrice,
    diff: Math.round((toPrice - fromPrice) * 100) / 100,
    warning:
      kind === "reducao" && sub.devices_enrolled == null
        ? "A quantidade de aparelhos vinculados ainda não foi sincronizada. A equipe confere antes de aplicar a redução."
        : null,
  };
}

/** Data prevista do encerramento (mesma regra do banco, 0054): próxima cobrança, senão hoje + aviso. */
export function cancelDate(
  sub: Pick<MdmSubscription, "next_charge_date">,
  noticeDays: number,
  today: string,
): string {
  if (sub.next_charge_date) return sub.next_charge_date;
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + noticeDays);
  return d.toISOString().slice(0, 10);
}

/** Dados de contratação que faltam no cadastro da loja (só esses são pedidos). */
export type ContactField = "responsavel" | "razao_social" | "documento" | "email" | "telefone";
export function missingContact(store: {
  legal_name: string | null;
  document: string | null;
  email: string | null;
  phone: string | null;
}): ContactField[] {
  const out: ContactField[] = ["responsavel"];
  if (!store.legal_name?.trim()) out.push("razao_social");
  if (!store.document?.replace(/\D/g, "")) out.push("documento");
  if (!store.email?.trim()) out.push("email");
  if (!store.phone?.trim()) out.push("telefone");
  return out;
}
export function validDocument(v: string): boolean {
  const d = v.replace(/\D/g, "");
  return d.length === 11 || d.length === 14;
}

/** CPF ou CNPJ com dígitos verificadores conferidos (só números; CNPJ alfanumérico ainda não é aceito). */
export function validTaxId(v: string): boolean {
  const d = v.replace(/\D/g, "");
  if (/^(\d)\1*$/.test(d)) return false;
  const digit = (n: string, w: number[]) => { const r = w.reduce((t, x, i) => t + x * Number(n[i]), 0) % 11; return r < 2 ? 0 : 11 - r; };
  const cpf = (n: number) => Array.from({ length: n }, (_, i) => n + 1 - i);
  if (d.length === 11) return digit(d, cpf(9)) === Number(d[9]) && digit(d, cpf(10)) === Number(d[10]);
  const cnpj = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  return d.length === 14 && digit(d, cnpj.slice(1)) === Number(d[12]) && digit(d, cnpj) === Number(d[13]);
}

/** Dashboard e cadastros abertos: pagamento já confirmado. Espelha mdm_access_ok (0075), que é quem decide no banco. */
export const hasAccess = (s: Pick<MdmSubscription, "status">) => s.status === "aguardando_ativacao" || s.status === "ativa" || s.status === "cancelamento_solicitado";

/** Aviso de validade do pacote ativo: a partir de 30 dias antes. Vencer não bloqueia nada. */
export function expiryNotice(s: Pick<MdmSubscription, "status" | "term_months" | "next_charge_date">, today: string): string | null {
  if (s.status !== "ativa" || !s.term_months || !s.next_charge_date) return null;
  const days = Math.round((Date.parse(`${s.next_charge_date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
  const on = s.next_charge_date.split("-").reverse().join("/");
  if (days > 30) return null;
  return days < 0 ? `Seus certificados venceram em ${on}. Peça a renovação à equipe. Nenhum aparelho é bloqueado por isso.`
    : `Seus certificados vencem em ${on}${days === 0 ? " (hoje)" : ` (${days} ${days === 1 ? "dia" : "dias"})`}. Peça a renovação à equipe.`;
}

/** Próximo passo explicado ao lojista para cada estado. */
export function nextStepText(
  s: Pick<MdmSubscription, "status" | "payment_mode" | "cancel_effective_date">,
): string {
  switch (s.status) {
    case "iniciada":
      return "Plano escolhido. Conclua a contratação (dados de contato e aceite dos termos) para a equipe combinar o pagamento. Nada foi cobrado e o MDM ainda não está ativo.";
    case "solicitada":
      return "Recebemos sua solicitação. A equipe vai entrar em contato para combinar o pagamento; o pagamento ainda não é feito pelo sistema.";
    case "aguardando_pagamento":
      return "Falta o pagamento. Voltar da página de pagamento não confirma o pagamento: a confirmação aparece aqui assim que o provedor avisa.";
    case "aguardando_ativacao":
      return "Pagamento confirmado — configuração do MDM em andamento. O MDM fica ativo quando a configuração terminar, sem nova cobrança.";
    case "ativa":
      return "Serviço ativo. Cadastre os iPhones e peça a inscrição de cada um nos detalhes do telefone.";
    case "cancelamento_solicitado":
      return `Cancelamento solicitado. Encerramento previsto${s.cancel_effective_date ? ` em ${s.cancel_effective_date.split("-").reverse().join("/")}` : ""}. Nenhum aparelho é alterado automaticamente.`;
    case "cancelada":
      return "Assinatura encerrada. Nenhum comando foi enviado aos aparelhos.";
    case "recusada":
      return "A contratação não foi aprovada. Fale com o suporte para saber mais.";
  }
}
