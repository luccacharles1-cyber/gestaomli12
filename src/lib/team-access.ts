// Acesso por perfil na interface. O banco é quem garante (RLS / has_store_permission); aqui só
// encaminhamos o usuário para onde ele pode trabalhar, inclusive em acessos por URL direta.

export const ATTENDANCE_PATH = "/app/atendimento";
export const CRM_PATH = "/app/clientes";
export const MY_SALES_PATH = "/app/minhas-vendas";
export const PRIVACY_PATH = "/app/privacidade";

/**
 * Páginas do Vendedor: Atendimento, Clientes e CRM e Minhas vendas (só com os dados que o banco libera para ele),
 * e a Central de Privacidade da própria conta (direitos do titular valem para todo usuário).
 */
export const SELLER_PATHS = [ATTENDANCE_PATH, CRM_PATH, MY_SALES_PATH, PRIVACY_PATH] as const;

export function allowedPathForSeller(path: string): boolean {
  return SELLER_PATHS.some((p) => path === p || path.startsWith(`${p}/`) || path.startsWith(`${p}?`));
}

/** Para onde mandar o usuário que abriu `path`: null = pode ficar. */
export function redirectForRole(role: string, path: string): string | null {
  if (role !== "seller") return null;
  return allowedPathForSeller(path) ? null : ATTENDANCE_PATH;
}

export type QueueKey = "todas" | "meus" | "sem-responsavel" | "sem-resposta";

/** Filas do Atendimento: o Vendedor vê as três dele; a gestão vê também "Todas". */
export function queuesFor(attendanceOnly: boolean): QueueKey[] {
  return attendanceOnly ? ["meus", "sem-responsavel", "sem-resposta"] : ["todas", "meus", "sem-responsavel", "sem-resposta"];
}

export function inQueue(queue: QueueKey, c: { assigned_to: string | null }, userId: string): boolean {
  if (queue === "meus") return c.assigned_to === userId;
  if (queue === "sem-responsavel") return c.assigned_to === null;
  return true;
}
