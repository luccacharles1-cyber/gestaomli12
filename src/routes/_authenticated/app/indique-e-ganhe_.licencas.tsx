import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ArrowLeft, Loader2 } from "lucide-react";
import { useStore } from "@/lib/store-context";
import { Field, rpc } from "@/components/mdm/shared";
import { LoadError, RewardBadge } from "@/components/referral/shared";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatDate } from "@/lib/format";
import type { RewardStatus } from "@/lib/referral";

export const Route = createFileRoute("/_authenticated/app/indique-e-ganhe_/licencas")({ component: MinhasLicencas });

type License = {
  id: string; status: RewardStatus; months: number; referred: string; granted_at: string; requested_at: string | null; activated_at: string | null;
  expires_at: string | null; phone: string | null; phone_hint: string | null; note: string | null;
};
type Data = { can_activate: boolean; licenses: License[]; phones: Array<{ id: string; model: string; hint: string }> };

const HINT: Partial<Record<RewardStatus, string>> = {
  processando: "Pedido enviado. A licença só fica ativa depois que o fornecedor de MDM confirmar o aparelho.",
  em_analise: "A equipe do Gestão MLI está conferindo esta recompensa.",
  falha_ativacao: "O fornecedor não confirmou o aparelho. Você pode tentar de novo.",
};

function MinhasLicencas() {
  const { store } = useStore();
  const [open, setOpen] = useState<License | null>(null);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["referral-licenses", store.id],
    queryFn: () => rpc<Data>("referral_licenses", { _store_id: store.id }),
  });
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <Link to="/app/indique-e-ganhe" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Indique e ganhe</Link>
      <PageHeader title="Minhas licenças" subtitle="Licenças MDM recebidas por indicação. Cada uma cobre um aparelho; os 12 meses começam na ativação confirmada, não na data em que você ganhou." />
      {error ? <LoadError error={error} onRetry={() => void refetch()} /> : isLoading || !data
        ? <div role="status" aria-label="Carregando" className="space-y-3"><Skeleton className="h-28 rounded-xl" /><Skeleton className="h-28 rounded-xl" /></div>
        : data.licenses.length === 0
          ? <p className="rounded-xl border bg-card px-4 py-10 text-center text-sm text-muted-foreground">Você ainda não tem licenças. Elas aparecem aqui quando uma loja indicada paga a primeira mensalidade elegível.</p>
          : (
            <ul className="divide-y rounded-xl border bg-card shadow-sm">
              {data.licenses.map((l) => {
                const ready = l.status === "disponivel" || l.status === "falha_ativacao";
                return (
                  <li key={l.id} className="flex flex-wrap items-start justify-between gap-4 p-4 text-sm">
                    <div className="min-w-0 flex-1 basis-64 space-y-1.5">
                      <RewardBadge status={l.status} />
                      <p className="break-words font-medium">{l.phone ? `${l.phone} · final ${l.phone_hint}` : `Licença de ${l.months} meses para 1 aparelho`}</p>
                      <p className="text-muted-foreground">Indicação de {l.referred} · recebida em {formatDate(l.granted_at)}</p>
                      {HINT[l.status] && <p className="text-muted-foreground">{HINT[l.status]}{l.note ? ` Motivo: ${l.note}` : ""}</p>}
                    </div>
                    <div className="space-y-2 sm:text-right">
                      {l.activated_at && l.expires_at
                        ? <p>{formatDate(l.activated_at)} a <b>{formatDate(l.expires_at)}</b></p>
                        : <p className="text-muted-foreground">Validade: {l.months} meses após a ativação</p>}
                      {ready && data.can_activate && <Button size="sm" onClick={() => setOpen(l)}>{l.status === "disponivel" ? "Ativar licença" : "Tentar de novo"}</Button>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
      {data && !data.can_activate && data.licenses.some((l) => l.status === "disponivel") && <p className="text-sm text-muted-foreground">Só o proprietário, ou quem gerencia a equipe e cadastra clientes do MDM, pode ativar.</p>}
      {open && data && <ActivateDialog license={open} phones={data.phones} onClose={() => setOpen(null)} />}
    </div>
  );
}

function ActivateDialog({ license, phones, onClose }: { license: License; phones: Data["phones"]; onClose: () => void }) {
  const { store } = useStore();
  const qc = useQueryClient();
  const [phone, setPhone] = useState(phones[0]?.id ?? "novo");
  const [f, setF] = useState({ model: "", serial_number: "", imei1: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fresh = phone === "novo";
  const ready = !fresh || (!!f.model.trim() && (!!f.serial_number.trim() || !!f.imei1.trim()));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !ready) return;
    setBusy(true); setError(null);
    try {
      await rpc("referral_activate", { _reward_id: license.id, _phone_id: fresh ? null : phone, _phone: fresh ? f : null });
      toast.success("Ativação solicitada. Você acompanha a situação aqui.");
      for (const k of ["referral-licenses", "referral-overview", "mdm-registry"]) void qc.invalidateQueries({ queryKey: [k, store.id] });
      onClose();
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Ativar licença</DialogTitle>
            <DialogDescription>Escolha o aparelho que vai usar esta licença. O prazo de {license.months} meses só começa quando o fornecedor de MDM confirmar o aparelho.</DialogDescription>
          </DialogHeader>
          <Field label="Aparelho">
            <Select value={phone} onValueChange={setPhone}>
              <SelectTrigger aria-label="Aparelho"><SelectValue /></SelectTrigger>
              <SelectContent>
                {phones.map((p) => <SelectItem key={p.id} value={p.id}>{p.model} · final {p.hint}</SelectItem>)}
                <SelectItem value="novo">Cadastrar outro aparelho</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {fresh && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Modelo *" className="sm:col-span-2"><Input aria-label="Modelo" maxLength={100} placeholder="Ex.: iPhone 13 128 GB" value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} /></Field>
              <Field label="Número de série"><Input aria-label="Número de série" maxLength={20} autoCapitalize="characters" value={f.serial_number} onChange={(e) => setF({ ...f, serial_number: e.target.value })} /></Field>
              <Field label="IMEI"><Input aria-label="IMEI" inputMode="numeric" maxLength={20} value={f.imei1} onChange={(e) => setF({ ...f, imei1: e.target.value })} /></Field>
              <p className="text-xs text-muted-foreground sm:col-span-2">Informe o número de série ou o IMEI.</p>
            </div>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancelar</Button>
            <Button disabled={busy || !ready}>{busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />}Solicitar ativação</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
