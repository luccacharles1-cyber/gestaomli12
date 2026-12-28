/** Só deixa virar link endereço http(s). Um "javascript:" ou "data:" vindo de um campo configurável executaria código. */
export function safeHref(url: string | null | undefined): string | undefined {
  const u = (url ?? "").trim();
  return /^https?:\/\//i.test(u) ? u : undefined;
}
