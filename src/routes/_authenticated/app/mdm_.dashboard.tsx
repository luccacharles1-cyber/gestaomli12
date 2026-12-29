import { createFileRoute, Navigate, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useStore } from "@/lib/store-context";
import { mdmServerStatus } from "@/lib/mdm.functions";
import { useMdm } from "@/components/mdm/plans";
import { MdmDashboard, SECTIONS, type Section } from "@/components/mdm/Dashboard";
import { MdmLoading, MdmLoadError } from "@/components/mdm/states";

// Dashboard do MDM: aberta com pagamento confirmado (antes disso, só "Meu plano MDM" para concluir e pagar), ou cortesia do proprietário (mdm_access no banco); senão, planos.
export const Route = createFileRoute("/_authenticated/app/mdm_/dashboard")({
  validateSearch: (s: Record<string, unknown>): { secao?: Section | undefined; pagamento?: "retorno" | undefined } => ({
    pagamento: s["pagamento"] === "retorno" ? "retorno" : undefined, // volta da página do Asaas: só faz a tela conferir no servidor
    secao: typeof s["secao"] === "string" && s["secao"] in SECTIONS ? (s["secao"] as Section) : undefined,
  }),
  component: DashboardPage,
});

function DashboardPage() {
  const { store } = useStore();
  const { secao, pagamento } = Route.useSearch();
  const navigate = useNavigate({ from: "/app/mdm/dashboard" });
  const { data, isLoading, error, refetch } = useMdm(store.id);
  const status = useServerFn(mdmServerStatus);
  const { data: server } = useQuery({ queryKey: ["mdm-server", store.id], queryFn: () => status({ data: { storeId: store.id } }), staleTime: 300_000 });
  if (isLoading) return <MdmLoading />;
  if (error || !data) return <MdmLoadError error={error} onRetry={() => refetch()} />;
  const free = data.access.complimentary;
  if (!data.open && !free) return <Navigate to="/app/mdm/planos" replace />;
  return (
    <MdmDashboard
      data={data}
      sub={free ? null : data.open}
      section={secao ?? "geral"}
      onSection={(s) => navigate({ search: { secao: s === "geral" ? undefined : s } })}
      server={server}
      returned={pagamento === "retorno"}
    />
  );
}
