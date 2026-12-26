import { createFileRoute, Navigate, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useStore } from "@/lib/store-context";
import { mdmServerStatus } from "@/lib/mdm.functions";
import { useMdm } from "@/components/mdm/plans";
import { MdmDashboard, SECTIONS, type Section } from "@/components/mdm/Dashboard";
import { MdmLoading, MdmLoadError } from "@/components/mdm/states";

// Dashboard do MDM: só com contratação pendente ou ativa; sem contratação volta para os planos.
export const Route = createFileRoute("/_authenticated/app/mdm_/dashboard")({
  validateSearch: (s: Record<string, unknown>): { secao?: Section | undefined } => ({
    secao: typeof s["secao"] === "string" && s["secao"] in SECTIONS ? (s["secao"] as Section) : undefined,
  }),
  component: DashboardPage,
});

function DashboardPage() {
  const { store } = useStore();
  const { secao } = Route.useSearch();
  const navigate = useNavigate({ from: "/app/mdm/dashboard" });
  const { data, isLoading, error, refetch } = useMdm(store.id);
  const status = useServerFn(mdmServerStatus);
  const { data: server } = useQuery({ queryKey: ["mdm-server"], queryFn: () => status(), staleTime: 300_000 });
  if (isLoading) return <MdmLoading />;
  if (error || !data) return <MdmLoadError error={error} onRetry={() => refetch()} />;
  if (!data.open) return <Navigate to="/app/mdm/planos" replace />;
  return (
    <MdmDashboard
      data={data}
      sub={data.open}
      section={secao ?? "geral"}
      onSection={(s) => navigate({ search: { secao: s === "geral" ? undefined : s } })}
      server={server}
    />
  );
}
