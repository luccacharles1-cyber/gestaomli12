import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { fetchCompany, fetchDocuments } from "@/lib/legal-client";
import { formatCnpj } from "@/lib/legal";

export const Route = createFileRoute("/juridico/")({
  loader: async () => {
    const [docs, company] = await Promise.all([fetchDocuments().catch(() => []), fetchCompany().catch(() => null)]);
    // Só o que tem versão publicada; rascunhos nunca aparecem aqui (nem para o administrador logado).
    return { docs: docs.filter((d) => d.current_version_id), company };
  },
  head: () => ({
    meta: [
      { title: "Central Jurídica — Gestão MLI" },
      { name: "description", content: "Termos de uso, política de privacidade e demais documentos da plataforma Gestão MLI." },
      { property: "og:title", content: "Central Jurídica — Gestão MLI" },
      { property: "og:type", content: "website" },
    ],
  }),
  component: JuridicoIndex,
});

function JuridicoIndex() {
  const { docs, company } = Route.useLoaderData();
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-widest text-gold">Central Jurídica</p>
      <h1 className="mt-2 text-2xl font-semibold">Documentos da plataforma</h1>
      <p className="mt-2 text-sm text-muted-foreground">Versões vigentes dos termos e políticas que regem o uso do Gestão MLI.</p>
      {docs.length === 0 ? (
        <div className="mt-8 rounded-xl border bg-card p-6 text-sm text-muted-foreground">
          Os documentos estão em elaboração e revisão jurídica. Esta página mostrará as versões vigentes assim que forem publicadas.
        </div>
      ) : (
        <ul className="mt-8 divide-y rounded-xl border bg-card">
          {docs.map((d) => (
            <li key={d.id}>
              <Link to="/juridico/$slug" params={{ slug: d.slug }} className="flex items-center gap-3 p-4 hover:bg-muted/50">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{d.title}</span>
                  {d.summary && <span className="block text-sm text-muted-foreground">{d.summary}</span>}
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {(company?.razao_social || company?.email_privacidade) && (
        <div className="mt-8 rounded-xl border bg-card p-4 text-sm">
          <p className="font-medium">Controladora e contato</p>
          {company.razao_social && <p className="mt-1 text-muted-foreground">{company.razao_social}{company.cnpj ? ` · CNPJ ${formatCnpj(company.cnpj)}` : ""}</p>}
          {company.endereco && <p className="text-muted-foreground">{company.endereco}</p>}
          {company.email_privacidade && <p className="mt-1">Privacidade e LGPD: <a className="underline" href={`mailto:${company.email_privacidade}`}>{company.email_privacidade}</a>{company.encarregado_nome ? ` (encarregado: ${company.encarregado_nome})` : ""}</p>}
          {company.email_juridico && <p>Jurídico: <a className="underline" href={`mailto:${company.email_juridico}`}>{company.email_juridico}</a></p>}
        </div>
      )}
    </div>
  );
}
