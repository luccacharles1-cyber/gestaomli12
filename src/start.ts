import { createStart, createCsrfMiddleware, createMiddleware } from "@tanstack/react-start";

import { renderErrorPage } from "./lib/error-page";
import { attachSupabaseAuth } from "@/integrations/supabase/auth-attacher";
import { csrfAllowed } from "./lib/app-origins";
import { nativeServerFnFetch } from "./lib/native-app";

const errorMiddleware = createMiddleware().server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    console.error(error);
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

// Start installs this automatically when src/start.ts is absent; defining the
// file opts out, so re-add it explicitly to keep server functions protected
// from cross-site requests.
// Além do próprio site, aceita só as telas dos aplicativos (app-origins.ts); outro site continua recusado.
const sameOrApp = (ctx: { request: Request }) =>
  csrfAllowed(
    {
      secFetchSite: ctx.request.headers.get("Sec-Fetch-Site"),
      origin: ctx.request.headers.get("Origin"),
      referer: ctx.request.headers.get("Referer"),
    },
    new URL(ctx.request.url).origin,
  );
const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
  secFetchSite: (_value, ctx) => sameOrApp(ctx),
  origin: (_value, ctx) => sameOrApp(ctx),
});

export const startInstance = createStart(() => ({
  // No app nativo as server functions vão para o site publicado; no navegador, fetch normal.
  ...(nativeServerFnFetch ? { serverFns: { fetch: nativeServerFnFetch } } : {}),
  functionMiddleware: [attachSupabaseAuth],
  requestMiddleware: [errorMiddleware, csrfMiddleware],
}));
