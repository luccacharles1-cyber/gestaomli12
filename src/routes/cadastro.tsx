import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { Loader2 } from "lucide-react";
import { rpc } from "@/components/mdm/shared";
import { keepReferral } from "@/lib/referral";

// Entrada do link de indicação (/cadastro?ref=CODIGO): confere o código no banco, guarda o comprovante e segue para criar a conta.
// Código inválido, programa pausado ou falha de rede não impedem o cadastro.
export const Route = createFileRoute("/cadastro")({
  validateSearch: (s: Record<string, unknown>): { ref?: string | undefined } => {
    const v = s["ref"];
    return { ref: typeof v === "string" || typeof v === "number" ? String(v).slice(0, 40) : undefined };
  },
  head: () => ({
    meta: [
      { title: "Criar conta — MLI Gestão" },
      { name: "description", content: "Cadastre sua empresa no Gestão MLI e organize sua loja em um só lugar." },
      { property: "og:title", content: "Cadastre sua loja no MLI Gestão" },
      { property: "og:description", content: "Estoque, vendas, clientes e financeiro da sua loja em um só lugar." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Cadastro,
});

type Visit = { valid: false } | { valid: true; token: string; expires_at: string };

function Cadastro() {
  const { ref } = Route.useSearch();
  const navigate = useNavigate();
  useEffect(() => {
    let active = true;
    void (async () => {
      for (let i = 0; ref && i < 2; i++) {
        try {
          const v = await rpc<Visit>("referral_visit", { _code: ref });
          if (v.valid) keepReferral(v);
          break;
        } catch { /* tenta mais uma vez e segue sem indicação */ }
      }
      if (active) navigate({ to: "/auth", search: { modo: "cadastro" }, replace: true });
    })();
    return () => { active = false; };
  }, [ref, navigate]);
  return (
    <div className="grid min-h-screen place-items-center bg-background" role="status" aria-label="Abrindo o cadastro">
      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
    </div>
  );
}
