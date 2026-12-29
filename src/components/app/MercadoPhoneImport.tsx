import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { mercadoPhoneImportRun, mercadoPhoneImportSetup, mercadoPhoneStatus } from "@/lib/mercado-phone.functions";
import { formatBRL } from "@/lib/money";
import { formatDate, formatDateTime, todayISO } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";

type Result = { found: number; imported: number; errors: number; ignored: number; skipped: number; error: string | null; at?: string; mirror?: boolean; updated?: number; removed?: number; problems?: string[] };

/**
 * Vendas → Mercado Phone: as vendas feitas no PDV do Mercado Phone entram sozinhas no Gestão MLI.
 * Ao abrir a tela (e a cada 3 minutos enquanto ela estiver aberta) o servidor importa as vendas novas.
 */
export function MercadoPhoneImport() {
  const { store, perms, member } = useStore();
  const isOwner = member.role === "owner";
  const qc = useQueryClient();
  const statusFn = useServerFn(mercadoPhoneStatus);
  const runFn = useServerFn(mercadoPhoneImportRun);
  const setupFn = useServerFn(mercadoPhoneImportSetup);
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState(todayISO());
  const { data: mp } = useQuery({ queryKey: ["mercado-phone-status", store.id], staleTime: 300_000, retry: false, queryFn: () => statusFn({ data: { storeId: store.id } }) });
  const stKey = ["mercado-phone-import", store.id];
  const { data } = useQuery({
    queryKey: stKey, enabled: !!mp?.connected,
    queryFn: async () => {
      const [st, errs] = await Promise.all([
        supabase.from("mercado_phone_import_state").select("*").eq("store_id", store.id).maybeSingle(),
        supabase.from("mercado_phone_imports").select("remote_id, status, last_error, remote_date, remote_total, client_name, attempts, sale_id").eq("store_id", store.id).neq("status", "importada").order("remote_date", { ascending: false }).limit(20),
      ]);
      const ok = await supabase.from("mercado_phone_imports").select("remote_id", { count: "exact", head: true }).eq("store_id", store.id).eq("status", "importada");
      return { state: st.data, pending: errs.data ?? [], importedCount: ok.count ?? 0 };
    },
  });

  async function run(force: boolean, retryRemoteId?: number) {
    if (!perms.registerSales) return;
    setBusy(true);
    try {
      const r = await runFn({ data: { storeId: store.id, force, ...(retryRemoteId ? { retryRemoteId } : {}) } });
      if (r.ran && r.summary) {
        if (r.summary.error) toast.error(r.summary.error);
        else if ("mirror" in r.summary) {
          const n = r.summary.imported + r.summary.updated + r.summary.removed;
          if (n) toast.success(`${n} venda(s) atualizada(s) conforme o Mercado Phone.`);
          else if (force) toast("Vendas e estoque iguais aos do Mercado Phone.");
          for (const k of ["sales", "historical-sales", "devices", "accessories", "accessories-count"]) qc.invalidateQueries({ queryKey: [k, store.id] });
        }
        else if (r.summary.imported) toast.success(`${r.summary.imported} venda(s) do Mercado Phone importada(s).`);
        else if (force) toast("Nenhuma venda nova no Mercado Phone.");
        if (r.summary.imported) { qc.invalidateQueries({ queryKey: ["sales", store.id] }); qc.invalidateQueries({ queryKey: ["finance"] }); }
      } else if (force && r.reason === "recent") toast("Importação feita há poucos segundos. Tente de novo em instantes.");
    } catch (e) { if (force) toast.error(e instanceof Error ? e.message : "Erro ao importar."); }
    setBusy(false);
    qc.invalidateQueries({ queryKey: stKey });
  }

  // Importa ao abrir e a cada 3 min (o servidor ignora chamadas com menos de 2 min de intervalo).
  const started = useRef(false);
  const configured = !!data?.state;
  useEffect(() => {
    if (!configured || !perms.registerSales) return;
    if (!started.current) { started.current = true; void run(false); }
    const t = setInterval(() => void run(false), 180_000);
    return () => clearInterval(t);
  }, [configured]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!mp?.connected || !data) return null;
  const last = data.state?.last_result as Result | null | undefined;

  if (!data.state) {
    if (!isOwner && !perms.manageTeam) return null;
    return (
      <section className="mb-4 rounded-xl border bg-card p-4 text-sm">
        <h2 className="font-semibold">Vendas do Mercado Phone</h2>
        <p className="mt-1 text-muted-foreground">As vendas feitas no PDV do Mercado Phone podem entrar sozinhas aqui, com cliente, itens, pagamentos (e o financeiro), troca e recibo. Nada é alterado no Mercado Phone.</p>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="space-y-1"><span className="block text-xs text-muted-foreground">Importar vendas a partir de</span><Input type="date" value={from} max={todayISO()} onChange={(e) => setFrom(e.target.value)} /></label>
          <Button disabled={busy || !from} onClick={async () => {
            setBusy(true);
            try { await setupFn({ data: { storeId: store.id, importFrom: from } }); toast.success("Importação ativada."); await qc.invalidateQueries({ queryKey: stKey }); }
            catch (e) { toast.error(e instanceof Error ? e.message : "Erro ao ativar."); }
            setBusy(false);
          }}>Ativar importação</Button>
        </div>
      </section>
    );
  }

  const mirror = data.state.mirror;
  return (
    <section className="mb-4 rounded-xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold">Vendas do Mercado Phone</h2>
          <p className="text-xs text-muted-foreground">
            {mirror ? "Espelhando vendas e estoque" : "Importando"} desde {formatDate(data.state.import_from)}{mirror ? "" : ` · ${data.importedCount} importada(s)`}
            {last?.at ? ` · última conferência ${formatDateTime(last.at)}` : ""}
            {last && !last.error ? ` (${last.found} no período, ${last.imported} nova(s)${last.mirror ? `, ${last.updated ?? 0} alterada(s), ${last.removed ?? 0} removida(s)` : ""})` : ""}
          </p>
        </div>
        {perms.registerSales && <Button size="sm" variant="outline" disabled={busy} onClick={() => run(true)}><RefreshCw className={`mr-1 h-4 w-4 ${busy ? "animate-spin" : ""}`} />{mirror ? "Atualizar agora" : "Importar agora"}</Button>}
      </div>
      {last?.error && <p className="mt-2 text-xs text-destructive">{last.error}</p>}
      {mirror && !!last?.problems?.length && (
        <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-destructive">{last.problems.map((p) => <li key={p}>{p}</li>)}</ul>
      )}
      {!mirror && data.pending.length > 0 && (
        <ul className="mt-3 divide-y rounded-lg border">
          {data.pending.map((p) => (
            <li key={p.remote_id} className="flex flex-wrap items-center gap-2 p-2 text-xs">
              <Badge variant="secondary" className={p.status === "erro" ? "bg-destructive/10 text-destructive" : ""}>{p.status === "erro" ? "Com erro" : "Ignorada"}</Badge>
              <span className="font-medium">Nº {p.remote_id}</span>
              <span className="text-muted-foreground">{p.remote_date ? formatDateTime(p.remote_date) : ""}{p.client_name ? ` · ${p.client_name}` : ""}{p.remote_total != null ? ` · ${formatBRL(p.remote_total)}` : ""}</span>
              <span className="w-full text-muted-foreground sm:w-auto sm:flex-1">{p.last_error}</span>
              {p.status === "erro" && perms.registerSales && <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(true, Number(p.remote_id))}>Tentar de novo</Button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

