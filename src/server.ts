import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { securityHeaders } from "./lib/security-headers";
import { corsHeadersFor } from "./lib/app-origins";

function withSecurityHeaders(request: Request, response: Response): Response {
  const add = securityHeaders(new URL(request.url).protocol === "https:");
  let headers: Headers;
  try {
    for (const [k, v] of Object.entries(add)) if (!response.headers.has(k)) response.headers.set(k, v);
    return response;
  } catch {
    // Cabeçalhos imutáveis (ex.: resposta de fetch repassada): copia para uma resposta nova.
    headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(add)) if (!headers.has(k)) headers.set(k, v);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
}

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    // Aplicativos (Capacitor): pré-verificação CORS das server functions, só para as origens dos apps.
    const cors = corsHeadersFor(request);
    if (cors && request.method === "OPTIONS") return withSecurityHeaders(request, new Response(null, { status: 204, headers: cors }));
    let response: Response;
    try {
      const handler = await getServerEntry();
      response = await normalizeCatastrophicSsrResponse(await handler.fetch(request, env, ctx));
    } catch (error) {
      console.error(error);
      response = new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    if (cors) response = withHeaders(response, cors);
    return withSecurityHeaders(request, response);
  },
};

function withHeaders(response: Response, add: Record<string, string>): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(add)) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
