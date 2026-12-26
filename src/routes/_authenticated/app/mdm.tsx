import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useStore } from "@/lib/store-context";
import { useMdm } from "@/components/mdm/plans";
import { MdmLoading, MdmLoadError } from "@/components/mdm/states";

// Entrada da aba MDM: sem contratação → página de planos; contratação pendente ou ativa, ou cortesia (decidida no banco) → dashboard.
export const Route = createFileRoute("/_authenticated/app/mdm")({ component: MdmEntry });

function MdmEntry() {
  const { store } = useStore();
  const { data, isLoading, error, refetch } = useMdm(store.id);
  if (isLoading) return <MdmLoading />;
  if (error || !data) return <MdmLoadError error={error} onRetry={() => refetch()} />;
  return <Navigate to={data.open || data.access.complimentary ? "/app/mdm/dashboard" : "/app/mdm/planos"} replace />;
}
