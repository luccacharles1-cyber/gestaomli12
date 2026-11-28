import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { mercadoPhoneStatus, mercadoPhoneSyncSale } from "@/lib/mercado-phone.functions";
import { formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export const MP_SYNC_LABEL: Record<string, string> = {
  pendente: "Pendente", enviando: "Enviando", sincronizada: "Sincronizada", erro: "Com erro", incerta: "Envio incerto — conferindo",
};
const tone = (s: string) => s === "sincronizada" ? "bg-success/15 text-success" : s === "erro" ? "bg-destructive/10 text-destructive" : s === "incerta" ? "bg-gold-soft" : "";

/** Venda → situação da sincronização com o Mercado Phone (pendente, sincronizada ou com erro). */
export function MercadoPhoneSaleStatus({ saleId, saleStatus }: { saleId: string; saleStatus: string }) {
  const { store, perms } = useStore();
  const qc = useQueryClient();
  const statusFn = useServerFn(mercadoPhoneStatus);
  const syncFn = useServerFn(mercadoPhoneSyncSale);
  const [busy, setBusy] = useState(false);
  const [showPayload, setShowPayload] = useState(false);
  const { data: mp } = useQuery({ queryKey: ["mercado-phone-status", store.id], staleTime: 300_000, retry: false, queryFn: () => statusFn({ data: { storeId: store.id } }) });
  const { data: imported } = useQuery({
    queryKey: ["mercado-phone-imported", saleId], enabled: !!mp?.connected,
    queryFn: async () => (await supabase.from("mercado_phone_imports").select("remote_id").eq("sale_id", saleId).maybeSingle()).data,
  });
  const key = ["mercado-phone-sale", saleId];
  const { data: row } = useQuery({
    queryKey: key, enabled: !!mp?.connected,
    refetchInterval: (q) => (["enviando", "incerta"].includes((q.state.data as { status?: string } | null)?.status ?? "") ? 5000 : false),
    queryFn: async () => (await supabase.from("mercado_phone_sales").select("*").eq("sale_id", saleId).maybeSingle()).data,
  });
  if (!mp?.connected) return null;
  if (imported) return (
    <section className="rounded-xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Mercado Phone</h2><Badge variant="secondary" className="bg-success/15 text-success">Importada do Mercado Phone · nº {imported.remote_id}</Badge></div>
      <p className="mt-2 text-xs text-muted-foreground">Venda feita no PDV do Mercado Phone. O estoque dela é controlado lá; ela não é enviada de volta.</p>
    </section>
  );

  async function send() {
    setBusy(true);
    try {
      const r = await syncFn({ data: { storeId: store.id, saleId } });
      if (r.status === "sincronizada") toast.success(`Venda sincronizada com o Mercado Phone (nº ${r.remoteId}).`);
      else if (r.status === "erro") toast.error(r.lastError ?? "Erro ao sincronizar.");
      else toast(r.lastError ?? MP_SYNC_LABEL[r.status]);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Erro ao sincronizar."); }
    setBusy(false);
    qc.invalidateQueries({ queryKey: key });
  }

  const status = row?.status ?? "pendente";
  const canSend = perms.registerSales && saleStatus === "concluida" && status !== "sincronizada" && status !== "enviando";
  return (
    <section className="rounded-xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Mercado Phone</h2>
        <div className="flex items-center gap-2">
          <Badge variant="secondary" className={tone(status)}>{MP_SYNC_LABEL[status] ?? status}{row?.remote_id ? ` · nº ${row.remote_id}` : ""}</Badge>
          {canSend && <Button size="sm" variant="outline" disabled={busy} onClick={send}><RefreshCw className={`mr-1 h-4 w-4 ${busy ? "animate-spin" : ""}`} />{row ? (status === "incerta" ? "Conferir e reenviar" : "Tentar novamente") : "Enviar ao Mercado Phone"}</Button>}
        </div>
      </div>
      {row?.last_error && <p className={`mt-2 text-xs ${status === "erro" ? "text-destructive" : "text-muted-foreground"}`}>{row.last_error}</p>}
      {!row && <p className="mt-2 text-xs text-muted-foreground">Ainda não sincronizada.</p>}
      {row && <p className="mt-1 text-[11px] text-muted-foreground">Atualizado em {formatDateTime(row.updated_at)} · tentativas de envio: {row.attempts}</p>}
      {row?.payload && (
        <div className="mt-2">
          <button type="button" className="text-xs underline" onClick={() => setShowPayload((v) => !v)}>{showPayload ? "Ocultar" : row.simulated ? "Ver o que seria enviado" : "Ver o que foi enviado"}</button>
          {showPayload && <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-muted p-2 text-[11px]">{JSON.stringify(row.payload, null, 2)}</pre>}
        </div>
      )}
    </section>
  );
}
