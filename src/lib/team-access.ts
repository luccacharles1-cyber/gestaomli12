// Acesso por perfil na interface. O banco é quem garante (RLS / has_store_permission); aqui só
// encaminhamos o usuário para onde ele pode trabalhar, inclusive em acessos por URL direta.

export const ATTENDANCE_PATH = "/app/atendimento";

/** O Vendedor só usa o Atendimento (o CRM do atendimento fica dentro dele). */
export function allowedPathForSeller(path: string): boolean {
  return path === ATTENDANCE_PATH || path.startsWith(`${ATTENDANCE_PATH}/`) || path.startsWith(`${ATTENDANCE_PATH}?`);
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
