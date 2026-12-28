import { createFileRoute } from "@tanstack/react-router";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const page = (status: number, text: string) =>
  new Response(
    `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Nota fiscal</title><body style="font-family:system-ui;padding:2rem;max-width:32rem;margin:auto"><p>${text}</p></body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    },
  );

/**
 * Link enviado ao cliente: token de 256 bits (só o hash fica no banco), válido por 30 dias e preso a UMA nota.
 * Abre o DANFE oficial guardado no bucket privado por um link assinado de 60 s. Nota cancelada não é servida.
 */
export const Route = createFileRoute("/api/public/nfce/$token")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        if (!TOKEN.test(params.token)) return page(404, "Link inválido.");
        const st = await import("@/lib/fiscal-store.server");
        const db = await st.admin();
        const link = await db
          .from("fiscal_links")
          .select("document_id,store_id,expires_at")
          .eq("token_hash", st.hashLinkToken(params.token))
          .maybeSingle();
        if (link.error)
          return page(503, "Não foi possível abrir agora. Tente de novo em instantes.");
        if (!link.data) return page(404, "Link inválido.");
        if (Date.parse(link.data.expires_at) < Date.now())
          return page(410, "Este link expirou. Peça um novo link à loja.");
        const doc = await db
          .from("fiscal_documents")
          .select("status,danfe_path")
          .eq("id", link.data.document_id)
          .eq("store_id", link.data.store_id)
          .maybeSingle();
        if (!doc.data) return page(404, "Link inválido.");
        if (doc.data.status === "cancelada") return page(410, "Esta nota fiscal foi cancelada.");
        if (doc.data.status !== "autorizada" || !doc.data.danfe_path)
          return page(404, "Nota fiscal indisponível no momento.");
        const s = await db.storage.from("fiscal-docs").createSignedUrl(doc.data.danfe_path, 60);
        if (s.error) return page(503, "Não foi possível abrir agora. Tente de novo em instantes.");
        return new Response(null, {
          status: 302,
          headers: {
            location: s.data.signedUrl,
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          },
        });
      },
    },
  },
});
