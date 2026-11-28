import { toCents } from "./money";

export const STAGES = ["novo", "atendimento", "proposta", "negociacao", "concluida", "perdida"] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABEL: Record<Stage, string> = {
  novo: "Novo contato",
  atendimento: "Atendimento",
  proposta: "Proposta enviada",
  negociacao: "Negociação",
  concluida: "Concluída",
  perdida: "Perdida",
};

export const ADJ_KINDS = ["bateria", "conservacao", "pecas", "defeitos"] as const;
export type AdjKind = (typeof ADJ_KINDS)[number];
export const ADJ_LABEL: Record<AdjKind, string> = {
  bateria: "Bateria",
  conservacao: "Conservação",
  pecas: "Peças trocadas",
  defeitos: "Defeitos",
};

export const EVAL_STATUS_LABEL: Record<string, string> = {
  aprovada: "Aprovada",
  pendente: "Aguardando aprovação",
  recusada: "Recusada",
  utilizada: "Usada em venda",
};

/** Mirrors the server: suggested = max(0, reference + Σ adjustments); null when there is no reference. */
export function suggestedCents(reference: string | number | null, adjustments: Array<string | number>): number | null {
  if (reference == null) return null;
  return Math.max(0, toCents(reference) + adjustments.reduce<number>((a, v) => a + toCents(v), 0));
}

/** Approval needed when there is no reference or the offer exceeds the suggestion. */
export function needsApproval(suggested: number | null, offeredCents: number): boolean {
  return suggested == null || offeredCents > suggested;
}

export function whatsappUrl(phone: string | null | undefined): string | null {
  let d = (phone ?? "").replace(/\D/g, "");
  if (d.length < 10) return null;
  if (d.length <= 11) d = `55${d}`;
  return `https://wa.me/${d}`;
}

/** Etapa que equivale a "Orçamento enviado" no funil atual: entrar nela cria o retorno automático. */
export const FOLLOWUP_STAGE: Stage = "proposta";
const CLOSED_STAGES: readonly Stage[] = ["concluida", "perdida"];

/** Próximo dia útil (seg–sex) depois de `iso` (YYYY-MM-DD). Espelha crm_next_business_day no banco. */
export function nextBusinessDayISO(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

/** Data (YYYY-MM-DD) de um instante no fuso de São Paulo. */
export function localDateISO(at: string | Date): string {
  return new Date(at).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/** Instante ISO de uma data local de São Paulo às 09:00 (o horário usado nos retornos automáticos). */
export function returnAtISO(dateISO: string): string {
  return new Date(`${dateISO}T09:00:00-03:00`).toISOString();
}

type RetOpp = { id: string; owner_id: string; stage: string };
type RetTask = { id: string; opportunity_id: string | null; due_at: string; done_at: string | null };
export type ReturnItem<O, T> = { opp: O; task: T | null };

/**
 * Meus retornos: negociações em aberto (não ganhas nem perdidas) sob responsabilidade de `userId`,
 * separadas pela tarefa pendente mais antiga de cada uma.
 */
export function classifyReturns<O extends RetOpp, T extends RetTask>(opps: O[], tasks: T[], userId: string, today: string) {
  const out = { hoje: [] as ReturnItem<O, T>[], atrasados: [] as ReturnItem<O, T>[], semRetorno: [] as ReturnItem<O, T>[], futuros: [] as ReturnItem<O, T>[] };
  for (const opp of opps) {
    if (opp.owner_id !== userId || CLOSED_STAGES.includes(opp.stage as Stage)) continue;
    const task = tasks.filter((t) => t.opportunity_id === opp.id && !t.done_at).sort((a, b) => a.due_at.localeCompare(b.due_at))[0] ?? null;
    if (!task) { out.semRetorno.push({ opp, task }); continue; }
    const day = localDateISO(task.due_at);
    (day < today ? out.atrasados : day === today ? out.hoje : out.futuros).push({ opp, task });
  }
  const byDue = (a: ReturnItem<O, T>, b: ReturnItem<O, T>) => (a.task?.due_at ?? "").localeCompare(b.task?.due_at ?? "");
  out.hoje.sort(byDue); out.atrasados.sort(byDue); out.futuros.sort(byDue);
  return out;
}
