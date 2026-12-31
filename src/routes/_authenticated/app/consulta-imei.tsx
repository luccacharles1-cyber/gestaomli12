import { createFileRoute } from "@tanstack/react-router";
import type { MouseEvent } from "react";
import { ExternalLink, Info } from "lucide-react";
import { IMEI_LOOKUP_URL } from "@/lib/imei-lookup";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_authenticated/app/consulta-imei")({
  head: () => ({
    meta: [
      { title: "Consulta IMEI — MLI Gestão" },
      {
        name: "description",
        content: "Consulta da situação de um aparelho pelo IMEI em site externo.",
      },
      { property: "og:title", content: "Consulta IMEI — MLI Gestão" },
      {
        property: "og:description",
        content: "Consulta da situação de um aparelho pelo IMEI em site externo.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ConsultaImei,
});

/**
 * No computador, abre o site numa janela menor sobre o Gestão MLI. Com noopener o navegador não diz se a janela abriu
 * (window.open devolve null sempre), então tela pequena, toque e clique com Ctrl/Cmd/Shift seguem o link normal.
 */
function openWindow(e: MouseEvent<HTMLAnchorElement>) {
  if (
    e.metaKey ||
    e.ctrlKey ||
    e.shiftKey ||
    !window.matchMedia("(min-width: 1024px) and (pointer: fine)").matches
  )
    return;
  e.preventDefault();
  const width = 900;
  const height = Math.min(720, window.screen.availHeight);
  const left = Math.round(window.screenX + (window.outerWidth - width) / 2);
  const top = Math.round(window.screenY + (window.outerHeight - height) / 2);
  window.open(
    IMEI_LOOKUP_URL,
    "_blank",
    `popup,noopener,noreferrer,width=${width},height=${height},left=${left},top=${top}`,
  );
}

/**
 * Sem iframe de propósito: o site responde com X-Frame-Options e CSP frame-ancestors que só aceitam o próprio domínio
 * (conferido em 31/12/2026). A consulta e o CAPTCHA acontecem só lá; nenhum IMEI ou resultado passa por aqui.
 */
export function ConsultaImei() {
  return (
    <div>
      <PageHeader
        title="Consulta IMEI"
        subtitle="Confira a situação de um aparelho celular pelo IMEI."
        actions={
          <Button asChild>
            <a
              href={IMEI_LOOKUP_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={openWindow}
            >
              <ExternalLink className="mr-1 h-4 w-4" aria-hidden="true" />
              Abrir site de consulta
            </a>
          </Button>
        }
      />
      <section className="max-w-2xl rounded-xl border bg-card p-5 sm:p-6">
        <h2 className="font-semibold">A consulta abre em uma janela separada</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          O site de consulta não permite ser exibido dentro de outros sistemas. O Gestão MLI
          continua aberto aqui. No celular, a consulta abre em uma nova aba.
        </p>
        <ol className="mt-4 list-decimal space-y-1.5 pl-5 text-sm">
          <li>Toque em “Abrir site de consulta”.</li>
          <li>Digite o IMEI e marque “Não sou um robô”.</li>
          <li>Toque em “Consultar” e veja o resultado no próprio site.</li>
        </ol>
        <p className="mt-5 flex gap-2 border-t pt-4 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Serviço externo: a disponibilidade depende do fornecedor. O Gestão MLI não recebe o IMEI
          digitado nem o resultado.
        </p>
      </section>
    </div>
  );
}
