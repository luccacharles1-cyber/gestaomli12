import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useStore } from "@/lib/store-context";
import { mdmServerStatus } from "@/lib/mdm.functions";
import { Offer, useMdm } from "@/components/mdm/plans";
import { MdmLoading, MdmLoadError } from "@/components/mdm/states";

// Página comercial do MDM. Continua acessível com a contratação pendente ou ativa ("Ver planos" / "Gerenciar plano").
// Em cortesia (decidida no banco) não há planos a mostrar: vai direto ao dashboard, menos em ?previa=1, que mostra a página
// como o lojista a verá, sem poder contratar (pacotes ainda desligados só chegam ao administrador, pela política do banco).
export const Route = createFileRoute("/_authenticated/app/mdm_/planos")({
  validateSearch: (s: Record<string, unknown>): { previa?: 1 | undefined } => ({ previa: String(s["previa"]) === "1" ? 1 : undefined }),
  component: PlansPage,
});

function PlansPage() {
  const { store, perms } = useStore();
  const { previa } = Route.useSearch();
  const { data, isLoading, error, refetch } = useMdm(store.id, !!previa);
  const status = useServerFn(mdmServerStatus);
  const { data: server } = useQuery({ queryKey: ["mdm-server", store.id], queryFn: () => status({ data: { storeId: store.id } }), staleTime: 300_000 });
  if (isLoading) return <MdmLoading />;
  if (error || !data) return <MdmLoadError error={error} onRetry={() => refetch()} />;
  if (previa)
    return (
      <div className="space-y-4">
        <p className="mx-auto max-w-6xl rounded-lg border border-gold/40 bg-gold-soft/20 p-3 text-sm">Prévia: é assim que seus clientes veem os planos. Aqui nada é contratado.</p>
        <Offer data={{ ...data, open: null, last: null, requests: [] }} canManage={false} checkout={!!server?.checkout} preview />
      </div>
    );
  if (data.access.complimentary) return <Navigate to="/app/mdm/dashboard" replace />;
  return <Offer data={data} canManage={perms.manageTeam} checkout={!!server?.checkout} />;
}
