import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { centsToDecimal, centsToInput, formatCents, parseBRLToCents, toCents } from "@/lib/money";
import { todayISO } from "@/lib/format";
import { PAYMENT_LABEL, type PaymentMethod } from "@/lib/sales";
import {
  RESERVATION_METHODS,
  REVERSAL_KIND_LABEL,
  validateReservationPayment,
} from "@/lib/reservations";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type PayForm = {
  amount: string;
  method: PaymentMethod;
  installments: string;
  paidOn: string;
  note: string;
};
const emptyPay = (): PayForm => ({
  amount: "",
  method: "pix",
  installments: "",
  paidOn: todayISO(),
  note: "",
});

/** Campos de um pagamento (valor, forma, parcelas no crédito, data e observação). */
function PaymentFields({
  value,
  onChange,
  idPrefix,
}: {
  value: PayForm;
  onChange: (v: PayForm) => void;
  idPrefix: string;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-amount`}>Valor (R$)</Label>
        <Input
          id={`${idPrefix}-amount`}
          inputMode="decimal"
          value={value.amount}
          onChange={(e) => onChange({ ...value, amount: e.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <Label>Forma de pagamento</Label>
        <Select
          value={value.method}
          onValueChange={(v) =>
            onChange({
              ...value,
              method: v as PaymentMethod,
              installments: v === "cartao_credito" ? value.installments : "",
            })
          }
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RESERVATION_METHODS.map((m) => (
              <SelectItem key={m} value={m}>
                {PAYMENT_LABEL[m]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {value.method === "cartao_credito" && (
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-inst`}>Parcelas</Label>
          <Input
            id={`${idPrefix}-inst`}
            inputMode="numeric"
            value={value.installments}
            onChange={(e) => onChange({ ...value, installments: e.target.value })}
          />
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-date`}>Data</Label>
        <Input
          id={`${idPrefix}-date`}
          type="date"
          max={todayISO()}
          value={value.paidOn}
          onChange={(e) => onChange({ ...value, paidOn: e.target.value })}
        />
      </div>
      <div className="space-y-1.5 sm:col-span-2">
        <Label htmlFor={`${idPrefix}-note`}>Observação (opcional)</Label>
        <Input
          id={`${idPrefix}-note`}
          value={value.note}
          onChange={(e) => onChange({ ...value, note: e.target.value })}
        />
      </div>
    </div>
  );
}

function installmentsOf(p: PayForm): number | null {
  const n = Number(p.installments);
  return p.method === "cartao_credito" && Number.isInteger(n) && n >= 1 ? n : null;
}

/** Nova reserva (ou cadastro de uma reserva antiga, só com status): cliente, valor total e sinal opcional. */
export function NewReservationDialog({
  device,
  open,
  onOpenChange,
  onDone,
}: {
  device: {
    id: string;
    model: string;
    storage: string | null;
    sale_price: number | string | null;
    status: string;
  };
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone: (reservationId: string) => void;
}) {
  const { store } = useStore();
  const [token, setToken] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [clientId, setClientId] = useState("");
  const [newClient, setNewClient] = useState({ name: "", whatsapp: "" });
  const [total, setTotal] = useState(
    device.sale_price != null ? centsToInput(toCents(device.sale_price)) : "",
  );
  const [notes, setNotes] = useState("");
  const [withDeposit, setWithDeposit] = useState(false);
  const [deposit, setDeposit] = useState<PayForm>(emptyPay);
  const { data: clients = [] } = useQuery({
    queryKey: ["reservation-clients", store.id],
    enabled: open,
    queryFn: async () =>
      (
        await supabase
          .from("clients")
          .select("id,name,whatsapp")
          .eq("store_id", store.id)
          .order("name")
      ).data ?? [],
  });

  async function submit() {
    if (busy) return;
    const totalCents = parseBRLToCents(total);
    if (!totalCents || totalCents <= 0) {
      toast.error("Informe o valor total do aparelho.");
      return;
    }
    const depCents = withDeposit ? parseBRLToCents(deposit.amount) : null;
    if (withDeposit) {
      const err = validateReservationPayment(depCents, totalCents);
      if (err) {
        toast.error(err);
        return;
      }
    }
    setBusy(true);
    try {
      let cid = clientId || null;
      if (!cid && newClient.name.trim()) {
        const { data: c, error } = await supabase
          .from("clients")
          .insert({
            store_id: store.id,
            name: newClient.name.trim(),
            whatsapp: newClient.whatsapp.trim() || null,
          })
          .select("id")
          .single();
        if (error) throw error;
        cid = c.id;
        setClientId(c.id);
      }
      const { data, error } = await supabase.rpc("reservation_create", {
        _store_id: store.id,
        _device_id: device.id,
        _client_id: cid,
        _total: Number(centsToDecimal(totalCents)),
        _notes: notes.trim() || null,
        _deposit:
          withDeposit && depCents
            ? {
                amount: centsToDecimal(depCents),
                method: deposit.method,
                installments: installmentsOf(deposit),
                paid_on: deposit.paidOn,
                note: deposit.note.trim() || null,
              }
            : null,
        _client_token: token,
      });
      if (error) throw error;
      toast.success(withDeposit ? "Reserva criada com o sinal registrado." : "Reserva criada.");
      setToken(crypto.randomUUID());
      onDone(data as string);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Não foi possível criar a reserva.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {device.status === "reservado" ? "Cadastrar dados da reserva" : "Reservar aparelho"}
          </DialogTitle>
          <DialogDescription>
            {device.model} {device.storage ?? ""}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Cliente</Label>
            <Select
              value={clientId || "none"}
              onValueChange={(v) => {
                setClientId(v === "none" ? "" : v);
                if (v !== "none") setNewClient({ name: "", whatsapp: "" });
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Selecionar" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Cadastrar agora / sem cliente</SelectItem>
                {clients.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                    {c.whatsapp ? ` · ${c.whatsapp}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!clientId && (
              <div className="flex gap-2">
                <Input
                  placeholder="Nome do cliente"
                  value={newClient.name}
                  onChange={(e) => setNewClient({ ...newClient, name: e.target.value })}
                />
                <Input
                  placeholder="WhatsApp"
                  className="w-36"
                  value={newClient.whatsapp}
                  onChange={(e) => setNewClient({ ...newClient, whatsapp: e.target.value })}
                />
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="res-total">Valor total do iPhone na reserva (R$)</Label>
            <Input
              id="res-total"
              inputMode="decimal"
              value={total}
              onChange={(e) => setTotal(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="res-notes">Observações</Label>
            <Textarea
              id="res-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
          <label className="flex items-center gap-2 text-sm font-medium">
            <Checkbox checked={withDeposit} onCheckedChange={(v) => setWithDeposit(v === true)} />
            Registrar sinal agora
          </label>
          {withDeposit && <PaymentFields value={deposit} onChange={setDeposit} idPrefix="dep" />}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Voltar
          </Button>
          <Button onClick={() => void submit()} disabled={busy}>
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Salvar reserva
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Registrar pagamento em uma reserva ativa (bloqueia zero, negativo e acima do saldo). */
export function RegisterPaymentDialog({
  reservationId,
  balanceCents,
  open,
  onOpenChange,
  onDone,
}: {
  reservationId: string;
  balanceCents: number;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone: () => void;
}) {
  const [form, setForm] = useState<PayForm>(emptyPay);
  const [token, setToken] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (busy) return;
    const cents = parseBRLToCents(form.amount);
    const err = validateReservationPayment(cents, balanceCents);
    if (err) {
      toast.error(err);
      return;
    }
    setBusy(true);
    const { error } = await supabase.rpc("reservation_add_payment", {
      _reservation_id: reservationId,
      _amount: Number(centsToDecimal(cents!)),
      _method: form.method,
      _installments: installmentsOf(form),
      _paid_on: form.paidOn || null,
      _note: form.note.trim() || null,
      _client_token: token,
    });
    setBusy(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Pagamento registrado.");
    setForm(emptyPay());
    setToken(crypto.randomUUID());
    onDone();
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Registrar pagamento</DialogTitle>
          <DialogDescription>Falta pagar: {formatCents(balanceCents)}</DialogDescription>
        </DialogHeader>
        <PaymentFields value={form} onChange={setForm} idPrefix="pay" />
        <Button
          type="button"
          variant="link"
          size="sm"
          className="justify-start px-0"
          onClick={() => setForm({ ...form, amount: centsToInput(balanceCents) })}
        >
          Usar o saldo total ({formatCents(balanceCents)})
        </Button>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Voltar
          </Button>
          <Button onClick={() => void submit()} disabled={busy}>
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Registrar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Estorno de um pagamento: correção do registro interno ou devolução efetiva ao cliente. */
export function ReversePaymentDialog({
  payment,
  open,
  onOpenChange,
  onDone,
}: {
  payment: { id: string; amount: number | string; method: PaymentMethod } | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone: () => void;
}) {
  const [kind, setKind] = useState<"correcao" | "devolucao">("correcao");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (!payment || busy) return;
    if (!reason.trim()) {
      toast.error("Informe o motivo do estorno.");
      return;
    }
    setBusy(true);
    const { error } = await supabase.rpc("reservation_reverse_payment", {
      _payment_id: payment.id,
      _kind: kind,
      _reason: reason.trim(),
    });
    setBusy(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success(kind === "correcao" ? "Registro corrigido." : "Devolução registrada.");
    setReason("");
    onDone();
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Estornar pagamento</DialogTitle>
          <DialogDescription>
            {payment
              ? `${PAYMENT_LABEL[payment.method]} · ${formatCents(toCents(payment.amount))}`
              : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {(["correcao", "devolucao"] as const).map((k) => (
            <label
              key={k}
              className={`flex cursor-pointer gap-2 rounded-lg border p-3 ${kind === k ? "border-primary bg-muted" : ""}`}
            >
              <input
                type="radio"
                name="reversal-kind"
                className="mt-1"
                checked={kind === k}
                onChange={() => setKind(k)}
              />
              <span>
                <span className="font-medium">{REVERSAL_KIND_LABEL[k]}</span>
                <span className="block text-xs text-muted-foreground">
                  {k === "correcao"
                    ? "Use quando o pagamento foi lançado por engano. O lançamento no financeiro é anulado e nenhum valor sai do caixa."
                    : "Use quando o valor foi devolvido ao cliente. O recebimento continua no histórico e entra uma saída de devolução no financeiro."}
                </span>
              </span>
            </label>
          ))}
          <div className="space-y-1.5">
            <Label htmlFor="rev-reason">Motivo</Label>
            <Textarea
              id="rev-reason"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Voltar
          </Button>
          <Button variant="destructive" onClick={() => void submit()} disabled={busy}>
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Confirmar estorno
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Cancelar a reserva: o aparelho volta a disponível; os pagamentos ficam no histórico. */
export function CancelReservationDialog({
  reservationId,
  paidCents,
  open,
  onOpenChange,
  onDone,
}: {
  reservationId: string;
  paidCents: number;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (busy) return;
    if (!reason.trim()) {
      toast.error("Informe o motivo do cancelamento.");
      return;
    }
    setBusy(true);
    const { error } = await supabase.rpc("reservation_cancel", {
      _reservation_id: reservationId,
      _reason: reason.trim(),
    });
    setBusy(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Reserva cancelada.");
    onDone();
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Cancelar reserva</DialogTitle>
          <DialogDescription>
            O aparelho volta a ficar disponível. O histórico de pagamentos é mantido.
          </DialogDescription>
        </DialogHeader>
        {paidCents > 0 && (
          <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            O cliente já pagou {formatCents(paidCents)}. Depois de cancelar, registre a devolução em
            cada pagamento (Estornar → Devolução ao cliente).
          </p>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="cancel-reason">Motivo</Label>
          <Textarea
            id="cancel-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Voltar
          </Button>
          <Button variant="destructive" onClick={() => void submit()} disabled={busy}>
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Cancelar reserva
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
