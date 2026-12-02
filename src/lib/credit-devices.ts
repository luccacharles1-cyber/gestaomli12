/**
 * Crediário → Aparelhos. Três status que nunca se misturam:
 *  - operação da loja (op_status): em análise → liberado (apto para venda no crediário) → vendido; encerrado
 *  - MDM (mdm_state): só o provedor confirma "bloqueado"/"ativo"; sem integração fica "não configurado"
 *  - financeiro: vem do contrato (creditSummary), não deste cadastro
 */
export type CreditDeviceOp = "em_analise" | "liberado" | "vendido" | "encerrado";
export type MdmState = "nao_configurado" | "desconhecido" | "ativo" | "bloqueado";
export type CreditDeviceFilter = "todos" | "estoque" | "em_analise" | "liberado" | "vendido" | "bloqueado";

export const OP_STATUS_LABEL: Record<CreditDeviceOp, string> = {
  em_analise: "Em análise", liberado: "Liberado", vendido: "Vendido", encerrado: "Encerrado",
};
export const MDM_STATE_LABEL: Record<MdmState, string> = {
  nao_configurado: "MDM não configurado", desconhecido: "Sem confirmação", ativo: "Ativo (confirmado)", bloqueado: "Bloqueado (confirmado)",
};
export const FILTER_LABEL: Record<CreditDeviceFilter, string> = {
  todos: "Todos", estoque: "Parado em estoque", em_analise: "Em análise", liberado: "Liberados", vendido: "Vendidos", bloqueado: "Bloqueados",
};
export const EVENT_LABEL: Record<string, string> = {
  cadastrado: "Cadastrado no crediário", status: "Status alterado", vinculado_contrato: "Vinculado ao contrato",
  desvinculado_contrato: "Desvinculado do contrato", mdm_confirmacao: "Confirmação do MDM",
};

type Row = {
  op_status: string; mdm_state: string; mdm_source: string | null; mdm_confirmed_at: string | null;
  devices?: { status: string } | null; credit_contracts?: { status: string } | null;
};

/**
 * Parado em estoque do crediário: cadastrado na operação (em análise ou liberado), aparelho ainda
 * disponível no estoque e sem contrato ativo. Vendido, entregue ou já vinculado a contrato ativo fica fora.
 */
export function isParkedInStock(r: Row): boolean {
  return (r.op_status === "em_analise" || r.op_status === "liberado")
    && r.devices?.status === "disponivel"
    && r.credit_contracts?.status !== "ativo";
}

/** Soma do custo de aquisição do que está parado em estoque; aparelhos sem custo ficam fora e são contados. */
export function parkedStockValue(rows: Array<Row & { device_id: string }>, purchaseCost: Map<string, number | string | null>, cents: (v: number | string | null) => number) {
  const parked = rows.filter(isParkedInStock);
  const withCost = parked.filter((r) => purchaseCost.get(r.device_id) != null);
  return { count: withCost.length, withoutCost: parked.length - withCost.length, totalCents: withCost.reduce((a, r) => a + cents(purchaseCost.get(r.device_id) ?? null), 0) };
}

/** "Bloqueado" só vale com confirmação do provedor; qualquer outra coisa não é bloqueio. */
export function isConfirmedLocked(r: Row): boolean {
  return r.mdm_state === "bloqueado" && r.mdm_source === "provedor" && Boolean(r.mdm_confirmed_at);
}

export function matchesFilter(r: Row, f: CreditDeviceFilter): boolean {
  if (f === "todos") return true;
  if (f === "bloqueado") return isConfirmedLocked(r);
  if (f === "estoque") return isParkedInStock(r);
  return r.op_status === f;
}

/** Busca por modelo, IMEI (dígitos em qualquer posição) ou nome do cliente. */
export function matchesSearch(q: string, r: { model?: string | null; imei?: string | null; client?: string | null }): boolean {
  const t = q.trim().toLowerCase();
  if (!t) return true;
  const digits = t.replace(/\D/g, "");
  return (r.model ?? "").toLowerCase().includes(t)
    || (r.client ?? "").toLowerCase().includes(t)
    || (digits.length >= 3 && (r.imei ?? "").replace(/\D/g, "").includes(digits));
}

/**
 * Integração de MDM: o projeto ainda não tem provedor oficial configurado.
 * Enquanto for null, "Atualizar do MDM", restrições, bloqueio e desbloqueio ficam desabilitados.
 */
export const MDM_INTEGRATION: null | { provider: string } = null;

/** O que falta para habilitar comandos reais (exibido na tela). */
export const MDM_MISSING = [
  "Provedor de MDM escolhido, com API oficial documentada para: inventário (número de série/IMEI), mecanismo de restrição autorizado para crediário (bloqueio com mensagem e telefone), desbloqueio, restrições e consulta de status.",
  "Retorno de confirmação do provedor (webhook assinado ou consulta de status), para só mostrar “Bloqueado” quando o provedor confirmar.",
  "Credenciais de API e URL do provedor, cadastradas só no servidor (Netlify).",
  "Apple Business Manager (da loja ou de parceiro) com os iPhones atribuídos ao MDM, supervisionados pelo Apple Configurator e fora do período provisório de 30 dias.",
  "Certificado push de MDM da Apple ativo no provedor.",
  "Identificador de cada aparelho no MDM (número de série/UDID) para casar com o IMEI do cadastro.",
  "Validação jurídica e consentimento do cliente no contrato (CDC e LGPD).",
];
