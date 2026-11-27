/** Ponto único para relatar erros capturados pelo error boundary da raiz.
 *  Hoje registra no console; conecte aqui um serviço de monitoramento (ex.: Sentry) se quiser. */
export function reportClientError(error: unknown, context: Record<string, unknown> = {}) {
  if (typeof window === "undefined") return;
  console.error("[MLI] erro na interface", { route: window.location.pathname, ...context }, error);
}
