import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useStore } from "@/lib/store-context";
import { mdmServerStatus } from "@/lib/mdm.functions";
import { Offer, useMdm } from "@/components/mdm/plans";
import { MdmLoading, MdmLoadError } from "@/components/mdm/states";

// Página comercial do MDM. Continua acessível com a contratação pendente ou ativa ("Ver planos" / "Gerenciar plano").
// Em cortesia (decidida no banco) não há planos a mostrar: vai direto ao dashboard.
export const Route = createFileRoute("/_authenticated/app/mdm_/planos")({ component: PlansPage });

function PlansPage() {
  const { store, perms } = useStore();
  const { data, isLoading, error, refetch } = useMdm(store.id);
  const status = useServerFn(mdmServerStatus);
  const { data: server } = useQuery({ queryKey: ["mdm-server"], queryFn: () => status(), staleTime: 300_000 });
  if (isLoading) return <MdmLoading />;
  if (error || !data) return <MdmLoadError error={error} onRetry={() => refetch()} />;
  if (data.access.complimentary) return <Navigate to="/app/mdm/dashboard" replace />;
  return <Offer data={data} canManage={perms.manageTeam} checkout={!!server?.checkout} />;
}
