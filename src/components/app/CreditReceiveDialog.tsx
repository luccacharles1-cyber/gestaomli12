import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { PAYMENT_LABEL } from "@/lib/sales";
import { formatBRL, formatCents, parseBRLToCents } from "@/lib/money";
import { formatDate, todayISO } from "@/lib/format";
import type { FinancialAccount } from "@/lib/finance";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** Abre o WhatsApp do cliente com o lembrete da próxima parcela em aberto. */
export function openCreditReminder(
  client: { name: string; whatsapp?: string | null } | null | undefined,
  installments: Array<{ number: number; due_date: string; amount: number | string; status: string }>,
) {
  if (!client?.whatsapp) { toast.error("Cliente sem WhatsApp cadastrado."); return; }
  const next = installments.filter((i) => ["aberto", "parcial"].includes(i.status)).sort((a, b) => a.due_date.localeCompare(b.due_date))[0];
  const text = encodeURIComponent(`Olá ${client.name}! Passando para lembrar da parcela ${next?.number ?? ""} do seu crediário, vencimento ${next ? formatDate(next.due_date) : ""}, valor ${next ? formatBRL(next.amount) : ""}. Qualquer dúvida, estamos à disposição.`);
  window.open(`https://wa.me/55${client.whatsapp.replace(/\D/g, "")}?text=${text}`, "_blank", "noopener");
}

/** Recebimento de parcelas pelo RPC receive_installments (da mais antiga para a mais nova, idempotente). */
export function CreditReceiveDialog({ open, onOpenChange, contractId, remainingCents, accounts, onSaved }: {
  open: boolean; onOpenChange: (v: boolean) => void; contractId: string; remainingCents: number; accounts: FinancialAccount[]; onSaved: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [accountId, setAccountId] = useState("");
  const [method, setMethod] = useState("pix");
  const [date, setDate] = useState(todayISO());
  const [busy, setBusy] = useState(false);

  async function receive(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const cents = parseBRLToCents(amount) ?? 0;
    if (cents <= 0 || !accountId) { toast.error("Informe valor e conta de destino."); return; }
    setBusy(true);
    const { error } = await supabase.rpc("receive_installments", {
      _contract_id: contractId, _amount: cents / 100, _account_id: accountId, _method: method, _received_at: date, _note: "", _client_token: crypto.randomUUID(),
    });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    toast.success("Recebimento registrado e parcelas atualizadas.");
    onOpenChange(false); setAmount("");
    onSaved();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>Receber parcela</DialogTitle></DialogHeader>
        <form onSubmit={receive} className="space-y-3">
          <p className="text-sm text-muted-foreground">Saldo do contrato: {formatCents(remainingCents)}. O valor é aplicado da parcela mais antiga para a mais nova e não gera novo faturamento.</p>
          <Fld label="Valor (R$)"><Input required value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" /></Fld>
          <div className="grid grid-cols-2 gap-3">
            <Fld label="Conta de destino"><Select value={accountId} onValueChange={setAccountId}><SelectTrigger><SelectValue placeholder="Selecionar" /></SelectTrigger><SelectContent>{accounts.filter((a) => a.active).map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent></Select></Fld>
            <Fld label="Meio"><Select value={method} onValueChange={setMethod}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{Object.entries(PAYMENT_LABEL).filter(([k]) => k !== "crediario").map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent></Select></Fld>
          </div>
          <Fld label="Data"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Fld>
          <DialogFooter><Button variant="outline" type="button" onClick={() => onOpenChange(false)}>Cancelar</Button><Button disabled={busy}>{busy ? "Registrando…" : "Confirmar recebimento"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Fld({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="space-y-1.5"><Label>{label}</Label>{children}</div>;
}
