// Erros do banco que podem ir para a tela. Só passam as mensagens escritas de propósito nas funções do banco
// (RAISE EXCEPTION sem ERRCODE = SQLSTATE P0001, em português) e a recusa de permissão; o resto (nomes de tabela,
// restrições, detalhes do PostgREST) fica só no log do servidor e a pessoa vê uma mensagem genérica.

type DbError = { message?: string | undefined; code?: string | undefined } | null | undefined;

export const GENERIC_ERROR = "Não foi possível concluir agora. Tente de novo.";

export function publicDbMessage(e: DbError, fallback = GENERIC_ERROR): string {
  if (e?.code === "P0001" && e.message) return e.message;
  if (e?.code === "42501") return "Sem permissão para esta ação.";
  return fallback;
}

/** Registra o erro técnico no servidor e devolve o Error com a mensagem que pode ir para a tela. */
export function dbError(context: string, e: DbError, fallback?: string): Error {
  console.error(`[${context}]`, e?.code ?? "", e?.message ?? "");
  return new Error(publicDbMessage(e, fallback));
}
