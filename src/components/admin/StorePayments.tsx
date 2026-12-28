import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { rpc } from "@/components/mdm/shared";
import { ConfirmDialog } from "@/components/admin/PlatformTabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatBRL, parseBRLToCents } from "@/lib/money";
import { formatDate, todayISO } from "@/lib/format";

type Payment = { id: string; source: "provedor" | "manual"; provider: string | null; reference: string; amount: number | null; status: string; paid_at: string | null; period_end: string | null; plan: string | null };
export const PAYMENT_LABEL: Record<string, string> = { pendente: "Pendente", pago: "Pago", falhou: "Falhou", estornado: "Estornado", chargeback: "Chargeback" };

/** Mensalidades do Gestão pagas pela loja. Sem provedor integrado, o administrador registra o que conferiu fora do sistema. */
export function StorePayments({ storeId, hasPlan }: { storeId: string; hasPlan: boolean }) {
  const qc = useQueryClient();
  const { data = [], error } = useQuery({ queryKey: ["admin-store-payments", storeId], queryFn: () => rpc<Payment[]>("admin_platform_payments", { _store_id: storeId }) });
  const [form, setForm] = useState<{ reference: string; amount: string; paid: string; until: string } | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; description: string; run: (reason: string) => Promise<unknown> } | null>(null);
  const done = () => { for (const k of ["admin-store-payments", "admin-store", "admin-stores", "admin-overview", "admin-audit", "admin-referrals"]) void qc.invalidateQueries({ queryKey: [k] }); };

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    const cents = parseBRLToCents(form.amount);
    if (!cents) { toast.error("Informe o valor pago."); return; }
    setConfirm({
      title: "Registrar mensalidade paga",
      description: `${formatBRL(cents / 100)} pago em ${formatDate(`${form.paid}T12:00:00`)}. Confirme só o que você conferiu no extrato: a assinatura passa a constar como paga e, se a loja foi indicada, a recompensa é avaliada.`,
      run: (reason) => rpc("admin_platform_payment", { _store_id: storeId, _reference: form.reference, _amount: cents / 100, _paid_on: form.paid, _period_end: form.until || null, _reason: reason }),
    });
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">Mensalidades do Gestão</p>
        {!form && <Button size="sm" variant="outline" disabled={!hasPlan} onClick={() => setForm({ reference: "", amount: "", paid: todayISO(), until: "" })}>Registrar mensalidade paga</Button>}
      </div>
      {!hasPlan && <p className="text-muted-foreground">Vincule um plano à loja para registrar mensalidades.</p>}
      {error && <p role="alert" className="text-destructive">{(error as Error).message}</p>}
      {form && (
        <form onSubmit={submit} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor="pay-ref">Referência do pagamento *</Label><Input id="pay-ref" required minLength={3} maxLength={100} placeholder="Ex.: ID do Pix no extrato" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></div>
          <div className="space-y-1"><Label htmlFor="pay-amount">Valor (R$) *</Label><Input id="pay-amount" required inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></div>
          <div className="space-y-1"><Label htmlFor="pay-date">Pago em *</Label><Input id="pay-date" type="date" required max={todayISO()} value={form.paid} onChange={(e) => setForm({ ...form, paid: e.target.value })} /></div>
          <div className="space-y-1"><Label htmlFor="pay-until">Período pago até</Label><Input id="pay-until" type="date" min={form.paid} value={form.until} onChange={(e) => setForm({ ...form, until: e.target.value })} /></div>
          <div className="flex gap-2 sm:col-span-2"><Button size="sm">Continuar</Button><Button size="sm" type="button" variant="ghost" onClick={() => setForm(null)}>Cancelar</Button></div>
        </form>
      )}
      {data.length === 0 ? <p className="text-muted-foreground">Nenhuma mensalidade registrada.</p> : (
        <ul className="divide-y">
          {data.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="break-all"><b>{PAYMENT_LABEL[p.status] ?? p.status}</b> · {p.amount != null ? formatBRL(p.amount) : "sem valor"} · {p.paid_at ? formatDate(p.paid_at) : "sem data"} · {p.source === "manual" ? `registro manual ${p.reference}` : p.provider}{p.plan ? ` · ${p.plan}` : ""}</span>
              {p.source === "manual" && p.status === "pago" && <Button size="sm" variant="ghost" onClick={() => setConfirm({
                title: "Marcar mensalidade como estornada", description: "A recompensa ligada a este pagamento vai para análise. O acesso da loja e os aparelhos não mudam.",
                run: (reason) => rpc("admin_platform_payment_reverse", { _payment_id: p.id, _reason: reason }),
              })}>Marcar estorno</Button>}
            </li>
          ))}
        </ul>
      )}
      {confirm && <ConfirmDialog title={confirm.title} description={confirm.description} onClose={() => setConfirm(null)}
        onConfirm={async (reason) => {
          try { await confirm.run(reason); } catch (e) { return (e as Error).message; }
          toast.success("Registrado na auditoria."); setForm(null); done(); return null;
        }} />}
    </div>
  );
}
