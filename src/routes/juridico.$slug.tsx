import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { fetchPublishedBySlug } from "@/lib/legal-client";
import { formatDateTime } from "@/lib/format";
import { LegalText } from "@/components/legal/LegalText";

export const Route = createFileRoute("/juridico/$slug")({
  loader: async ({ params }) => {
    if (!/^[a-z0-9-]{3,60}$/.test(params.slug)) return { doc: null, version: null };
    return fetchPublishedBySlug(params.slug).catch(() => ({ doc: null, version: null }));
  },
  head: ({ loaderData }) => {
    const title = loaderData?.version ? `${loaderData.version.title} — Gestão MLI` : "Documento — Gestão MLI";
    return { meta: [{ title }, { property: "og:title", content: title }, { property: "og:type", content: "article" }] };
  },
  component: LegalDocumentPage,
});

function LegalDocumentPage() {
  const { version } = Route.useLoaderData();
  return (
    <article>
      <Link to="/juridico" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Central Jurídica</Link>
      {!version ? (
        <div className="mt-6 rounded-xl border bg-card p-6 text-sm text-muted-foreground">
          Este documento ainda está em elaboração e revisão jurídica. A versão vigente aparecerá aqui quando for publicada.
        </div>
      ) : (
        <>
          <h1 className="mt-4 text-2xl font-semibold">{version.title}</h1>
          <p className="mt-1 text-xs text-muted-foreground">
            Versão {version.version_number} · publicada em {formatDateTime(version.published_at)}
            {version.content_sha256 && <> · SHA-256 <span className="break-all font-mono">{version.content_sha256.slice(0, 16)}…</span></>}
          </p>
          <div className="mt-6 rounded-xl border bg-card p-5 sm:p-8">
            <LegalText content={version.content} />
          </div>
        </>
      )}
    </article>
  );
}
