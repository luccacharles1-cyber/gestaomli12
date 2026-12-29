// Origens das telas dentro dos aplicativos (Capacitor: iOS usa capacitor://localhost, Android https://localhost).
// Só elas, além do próprio site, podem chamar as server functions de outra origem. A autorização continua sendo o
// token do usuário conferido no servidor (requireSupabaseAuth); a origem só decide se o navegador deixa a chamada sair.
export const APP_ORIGINS = ["capacitor://localhost", "https://localhost"] as const;

export const SERVER_FN_BASE = "/_serverFn/";

export function isAppOrigin(origin: string | null | undefined): boolean {
  return !!origin && (APP_ORIGINS as readonly string[]).includes(origin);
}

/** Proteção entre sites das server functions: mesmo site, ou o app nativo (nunca outro site). */
export function csrfAllowed(
  h: { secFetchSite: string | null; origin: string | null; referer: string | null },
  requestOrigin: string,
): boolean {
  if (h.secFetchSite !== null) {
    if (h.secFetchSite === "same-origin") return true;
    return (
      (h.secFetchSite === "cross-site" || h.secFetchSite === "same-site") && isAppOrigin(h.origin)
    );
  }
  if (h.origin !== null) return h.origin === requestOrigin || isAppOrigin(h.origin);
  if (h.referer === null) return false;
  try {
    return new URL(h.referer).origin === requestOrigin;
  } catch {
    return false;
  }
}

/** Cabeçalhos CORS só para chamadas do app às server functions (sem cookies: o login vai no Authorization). */
export function corsHeadersFor(request: Request): Record<string, string> | null {
  const origin = request.headers.get("Origin");
  if (!isAppOrigin(origin) || !new URL(request.url).pathname.startsWith(SERVER_FN_BASE))
    return null;
  return {
    "Access-Control-Allow-Origin": origin!,
    "Access-Control-Allow-Methods": "GET, POST",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, x-tsr-serverfn",
    "Access-Control-Expose-Headers": "x-tss-raw, x-tss-serialized, Content-Type",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

/** No app nativo, as chamadas relativas às server functions vão para o site publicado. */
export function serverFnUrl(input: RequestInfo | URL, apiOrigin: string): RequestInfo | URL {
  if (typeof input === "string" && input.startsWith(SERVER_FN_BASE))
    return apiOrigin.replace(/\/+$/, "") + input;
  return input;
}
