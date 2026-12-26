import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Loader2, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

// Contexto explícito da loja administrada: o banco só libera os dados da loja depois de
// admin_open_store_context (loja + motivo, vale 30 min) e registra cada abertura e fechamento.

type Ctx = { store_id: string; store_name: string; expires_at: string };

/** Pede o motivo, abre o contexto da loja e só então mostra o conteúdo. Fecha ao sair. */
export function StoreContextGate({ storeId, storeName, onCancel, children }: { storeId: string; storeName: string; onCancel: () => void; children: ReactNode }) {
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => {
    // Sai da loja ao fechar a janela (o banco também vence o contexto em 30 minutos).
    void supabase.rpc("admin_close_store_context");
  }, []);

  async function open(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const r = await supabase.rpc("admin_open_store_context", { _store_id: storeId, _reason: reason });
    setBusy(false);
    if (r.error) { setError(r.error.message); return; }
    setCtx(r.data as unknown as Ctx);
  }

  if (!ctx) {
    return (
      <form onSubmit={open} className="space-y-3 text-sm">
        <p className="flex items-center gap-2 font-medium"><ShieldCheck className="h-4 w-4 text-gold" />Acessar os dados de {storeName}</p>
        <p className="text-muted-foreground">O acesso fica registrado na auditoria com o motivo e vale por 30 minutos, só para esta loja.</p>
        <div className="space-y-1">
          <Label htmlFor="ctx-reason">Motivo do acesso *</Label>
          <Textarea id="ctx-reason" required minLength={5} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: suporte pedido pelo proprietário, conferir assinatura" />
        </div>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex gap-2">
          <Button disabled={busy || reason.trim().length < 5}>{busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Acessar loja</Button>
          <Button type="button" variant="ghost" onClick={onCancel}>Cancelar</Button>
        </div>
      </form>
    );
  }
  return (
    <div className="space-y-4">
      <p className="rounded-lg border border-gold/40 bg-gold-soft px-3 py-2 text-xs">
        Administrando <b>{ctx.store_name}</b> · acesso registrado · vale até {formatDateTime(ctx.expires_at)}
      </p>
      {children}
    </div>
  );
}

/** Para ações rápidas fora de uma janela da loja: abre o contexto se ainda não houver um válido. */
export async function ensureStoreContext(storeId: string, storeName: string): Promise<boolean> {
  const ok = await supabase.rpc("admin_store_context_ok", { _store_id: storeId });
  if (ok.data === true) return true;
  const reason = window.prompt(`Esta ação mexe nos dados de "${storeName}". O acesso fica registrado na auditoria. Motivo do acesso:`);
  if (!reason || reason.trim().length < 5) return false;
  const r = await supabase.rpc("admin_open_store_context", { _store_id: storeId, _reason: reason.trim() });
  if (r.error) { window.alert(r.error.message); return false; }
  return true;
}
