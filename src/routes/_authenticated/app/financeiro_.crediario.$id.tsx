import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ArrowLeft, Loader2, MessageCircle, Smartphone } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import {
  CREDIT_FINANCIAL_LABEL, ENTRY_STATUS_LABEL, INSTALLMENT_STATUS_LABEL,
  creditSummary, daysOverdue, installmentStatus, maskImei,
  type CreditContract, type CreditInstallment, type FinancialAccount, type FinancialEntry, type CreditFinancialStatus,
} from "@/lib/finance";
import { PAYMENT_LABEL } from "@/lib/sales";
import { formatBRL, formatCents, toCents } from "@/lib/money";
import { formatDate, formatDateTime, todayISO } from "@/lib/format";
import { PageHeader } from "@/components/app/PageHeader";
import { CreditReceiveDialog, openCreditReminder } from "@/components/app/CreditReceiveDialog";
import { MDM_INTEGRATION, MDM_STATE_LABEL, OP_STATUS_LABEL, isConfirmedLocked, type CreditDeviceOp, type MdmState } from "@/lib/credit-devices";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export const Route = createFileRoute("/_authenticated/app/financeiro_/crediario/$id")({
  head: () => ({ meta: [{ title: "Crediário — MLI Gestão" }, { name: "description", content: "Detalhes da venda em crediário: cliente, iPhone, parcelas, pagamentos e dispositivo." }] }),
  component: CrediarioDetalhe,
});

type Detail = {
  contract: CreditContract & { clients: { name: string; whatsapp: string | null } | null; sales: { id: string; receipt_number: number | null; created_at: string; total: number | string } | null };
  installments: CreditInstallment[];
  entries: Array<FinancialEntry & { financial_accounts: { name: string } | null }>;
  devices: Array<{ price: number | string; devices: { model: string; storage: string | null; color: string | null; condition: string | null; imei1: string | null; imei2: string | null; serial_number: string | null; status: string } | null }>;
  events: Array<{ id: string; event: string; created_at: string; actor: string | null }>;
  members: Array<{ user_id: string; email: string | null }>;
  accounts: FinancialAccount[];
};

const EVENT_LABEL: Record<string, string> = {
  concluida: "Venda concluída", crediario: "Contrato de crediário criado", recebimento_crediario: "Recebimento de parcela",
  cancelada: "Venda cancelada", estorno: "Recebimento estornado",
};

function CrediarioDetalhe() {
  const { id } = Route.useParams();
  const { store, perms } = useStore();
  const qc = useQueryClient();
  const today = todayISO();
  const [receiveOpen, setReceiveOpen] = useState(false);
  const key = ["credit-detail", store.id, id];
  const { data, isLoading, error } = useQuery({
    queryKey: key,
    enabled: perms.viewFinance,
    queryFn: async (): Promise<Detail | null> => {
      const c = await supabase.from("credit_contracts")
        .select("*, clients(name, whatsapp), sales(id, receipt_number, created_at, total)")
        .eq("id", id).eq("store_id", store.id).maybeSingle();
      if (c.error) throw c.error;
      if (!c.data) return null;
      const saleId = c.data.sale_id;
      const [inst, ent, items, evs, mem, acc] = await Promise.all([
        supabase.from("credit_installments").select("*").eq("contract_id", id).order("number"),
        supabase.from("financial_entries").select("*, financial_accounts(name)").eq("contract_id", id).order("created_at"),
        supabase.from("sale_items").select("price, devices(model, storage, color, condition, imei1, imei2, serial_number, status)").eq("sale_id", saleId),
        supabase.from("sale_events").select("id, event, created_at, actor").eq("sale_id", saleId).order("created_at"),
        supabase.from("store_members").select("user_id, email").eq("store_id", store.id),
        supabase.from("financial_accounts").select("*").eq("store_id", store.id).order("created_at"),
      ]);
      for (const q of [inst, ent, items, evs, mem, acc]) if (q.error) throw q.error;
      return {
        contract: c.data as Detail["contract"], installments: (inst.data ?? []) as CreditInstallment[],
        entries: (ent.data ?? []) as Detail["entries"], devices: (items.data ?? []) as Detail["devices"],
        events: (evs.data ?? []) as Detail["events"], members: mem.data ?? [], accounts: (acc.data ?? []) as FinancialAccount[],
      };
    },
  });

  const { data: creditDevices = [] } = useQuery({
    queryKey: ["credit-devices-of-contract", store.id, id], enabled: perms.viewFinance,
    queryFn: async () => {
      const r = await supabase.from("credit_devices").select("id, op_status, mdm_state, mdm_source, mdm_confirmed_at, updated_at").eq("contract_id", id);
      return r.error ? [] : (r.data ?? []);
    },
  });

  if (!perms.viewFinance)
    return <div className="mx-auto max-w-4xl"><PageHeader title="Crediário" /><p className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">Você não tem permissão para consultar o financeiro. Peça ao proprietário para liberar o acesso.</p></div>;
  if (isLoading) return <div className="grid place-items-center py-24"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (error) return <p className="text-destructive">Erro ao carregar o contrato.</p>;
  if (!data) return <div className="mx-auto max-w-4xl"><PageHeader title="Crediário" /><p className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">Contrato não encontrado nesta loja.</p></div>;

  const { contract: c, installments, entries, devices, events, members } = data;
  const cd = creditDevices[0];
  const s = creditSummary(c, installments, today, toCents);
  const who = (uid: string | null) => members.find((m) => m.user_id === uid)?.email ?? (uid ? "membro da equipe" : "—");
  const canReceive = perms.registerPayments && c.status === "ativo";
  const refresh = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ["finance"] }); };

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <Link to="/app/financeiro" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"><ArrowLeft className="h-4 w-4" />Crediário</Link>
      <PageHeader
        title={`Crediário — ${c.clients?.name ?? "Cliente"}`}
        subtitle={`${c.sales?.receipt_number ? `Venda nº ${c.sales.receipt_number} · ` : ""}contrato de ${formatDate(c.created_at)} · ${c.installments_count}x sem juros`}
        actions={<>
          {canReceive && <Button size="sm" onClick={() => setReceiveOpen(true)}>Receber parcela</Button>}
          <Button size="sm" variant="outline" onClick={() => openCreditReminder(c.clients, installments)}><MessageCircle className="mr-1 h-4 w-4" />Lembrar no WhatsApp</Button>
        </>}
      />

      <div className="grid gap-3 md:grid-cols-2">
        <section className="rounded-xl border bg-card p-4 text-sm">
          <p className="text-xs text-muted-foreground">Cliente</p>
          <p className="mt-1 font-medium">{c.clients?.name ?? "—"}</p>
          <p className="text-muted-foreground">{c.clients?.whatsapp ?? "Sem WhatsApp cadastrado"}</p>
          {c.sales && <Link to="/app/vendas/$id" params={{ id: c.sales.id }} className="mt-2 inline-block text-xs underline">Ver venda{c.sales.receipt_number ? ` nº ${c.sales.receipt_number}` : ""}</Link>}
        </section>
        <section className="rounded-xl border bg-card p-4 text-sm">
          <p className="text-xs text-muted-foreground">iPhone vinculado à venda</p>
          {devices.filter((d) => d.devices).length ? devices.filter((d) => d.devices).map((d, idx) => (
            <div key={idx} className="mt-1">
              <p className="font-medium">{[d.devices!.model, d.devices!.storage, d.devices!.color].filter(Boolean).join(" · ")}</p>
              <p className="font-mono text-xs text-muted-foreground">IMEI {maskImei(d.devices!.imei1) ?? "não informado"}</p>
            </div>
          )) : <p className="mt-1 text-muted-foreground">Nenhum aparelho com IMEI nesta venda.</p>}
        </section>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi label="Entrada" value={formatBRL(c.down_payment)} />
        <Kpi label="Financiado" value={formatCents(s.financedCents)} />
        <Kpi label="Pago" value={formatCents(s.paidCents)} />
        <Kpi label="Saldo" value={formatCents(s.remainingCents)} highlight />
        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs text-muted-foreground">Situação financeira</p>
          <p className="mt-1"><FinBadge status={s.status} /></p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {s.status === "em_atraso" ? `${s.overdueCount} parcela(s) vencida(s) · ${formatCents(s.overdueCents)} · há ${s.maxDaysLate} dia(s)` : s.nextDue ? `Próximo vencimento ${formatDate(s.nextDue.dueDate)}` : `${s.paidCount}/${c.installments_count} pagas`}
          </p>
        </div>
      </div>

      <section className="overflow-x-auto rounded-xl border bg-card">
        <h2 className="border-b p-4 font-semibold">Parcelas <span className="text-sm font-normal text-muted-foreground">· {s.paidCount}/{c.installments_count} pagas</span></h2>
        <table className="w-full text-sm">
          <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="p-3">Nº</th><th className="p-3">Vencimento</th><th className="p-3">Valor</th><th className="hidden p-3 sm:table-cell">Pago</th><th className="hidden p-3 sm:table-cell">Pago em</th><th className="p-3">Situação</th></tr></thead>
          <tbody>
            {installments.map((i) => {
              const st = installmentStatus(i, today);
              return (
                <tr key={i.id} className="border-b last:border-0">
                  <td className="p-3">{i.number}</td>
                  <td className="p-3">{formatDate(i.due_date)}</td>
                  <td className="p-3">{formatBRL(i.amount)}</td>
                  <td className="hidden p-3 sm:table-cell">{formatBRL(i.paid_amount)}</td>
                  <td className="hidden p-3 text-muted-foreground sm:table-cell">{i.paid_at ? formatDate(i.paid_at) : "—"}</td>
                  <td className="p-3">
                    <Badge variant="secondary" className={st === "pago" ? "bg-success/15 text-success" : st === "vencido" ? "bg-destructive/10 text-destructive" : ""}>{INSTALLMENT_STATUS_LABEL[st]}</Badge>
                    {st === "vencido" && <span className="ml-2 block text-xs text-destructive sm:inline">há {daysOverdue(i.due_date, today)} dia(s)</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className="overflow-x-auto rounded-xl border bg-card">
        <h2 className="border-b p-4 font-semibold">Pagamentos</h2>
        <table className="w-full text-sm">
          <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="p-3">Data</th><th className="p-3">Meio</th><th className="hidden p-3 sm:table-cell">Conta</th><th className="p-3">Valor</th><th className="p-3">Situação</th><th className="hidden p-3 sm:table-cell">Registrado por</th></tr></thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id} className="border-b last:border-0">
                <td className="p-3">{e.paid_at ? formatDate(e.paid_at) : formatDate(e.created_at)}</td>
                <td className="p-3">{e.method ? (PAYMENT_LABEL as Record<string, string>)[e.method] ?? e.method : "—"}</td>
                <td className="hidden p-3 text-muted-foreground sm:table-cell">{e.financial_accounts?.name ?? "—"}</td>
                <td className={`p-3 font-medium ${e.reversal_of ? "text-destructive" : "text-success"}`}>{e.reversal_of ? "-" : "+"}{formatBRL(e.amount)}</td>
                <td className="p-3">{e.reversal_of ? <span className="text-destructive">Estorno{e.reversal_reason ? ` · ${e.reversal_reason}` : ""}</span> : ENTRY_STATUS_LABEL[e.status] ?? e.status}</td>
                <td className="hidden p-3 text-muted-foreground sm:table-cell">{who(e.created_by)}</td>
              </tr>
            ))}
            {!entries.length && <tr><td colSpan={6} className="p-6 text-center text-muted-foreground">Nenhum pagamento de parcela registrado ainda.</td></tr>}
          </tbody>
        </table>
      </section>

      <section className="space-y-3 rounded-xl border bg-card p-4 text-sm">
        <h2 className="flex items-center gap-2 font-semibold"><Smartphone className="h-4 w-4" />Dispositivo</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Situação financeira</p><p className="mt-1"><FinBadge status={s.status} /></p></div>
          <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Comando de bloqueio</p><p className="mt-1 font-medium">Nenhum</p><p className="text-[11px] text-muted-foreground">Comandos ainda não habilitados.</p></div>
          <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Status confirmado do iPhone</p><p className={`mt-1 font-medium ${creditDevices.some(isConfirmedLocked) ? "text-destructive" : ""}`}>{cd ? (creditDevices.some(isConfirmedLocked) ? MDM_STATE_LABEL.bloqueado : MDM_STATE_LABEL[cd.mdm_state as MdmState] ?? "Não monitorado") : "Não monitorado"}</p><p className="text-[11px] text-muted-foreground">{cd ? `Na lista de Aparelhos do crediário (${OP_STATUS_LABEL[cd.op_status as CreditDeviceOp] ?? cd.op_status}). ` : ""}{MDM_INTEGRATION ? "" : "O Gestão MLI ainda não está ligado a um MDM; o bloqueio segue na ferramenta atual."}</p></div>
        </div>
        <p className="text-xs text-muted-foreground">Vínculo: o iPhone acima é o da venda nº {c.sales?.receipt_number ?? "—"}. O status do aparelho só será exibido quando um provedor de MDM confirmar.</p>
        <div>
          <p className="mb-1 text-xs text-muted-foreground">Histórico</p>
          <ul className="space-y-1">
            {events.map((ev) => <li key={ev.id} className="text-xs"><span className="text-muted-foreground">{formatDateTime(ev.created_at)}</span> · {EVENT_LABEL[ev.event] ?? ev.event} · {who(ev.actor)}</li>)}
            {!events.length && <li className="text-xs text-muted-foreground">Sem registros.</li>}
          </ul>
        </div>
      </section>

      {canReceive && <CreditReceiveDialog open={receiveOpen} onOpenChange={setReceiveOpen} contractId={c.id} remainingCents={s.remainingCents} accounts={data.accounts} onSaved={refresh} />}
    </div>
  );
}

function FinBadge({ status }: { status: CreditFinancialStatus }) {
  const cls = status === "quitado" ? "bg-success/15 text-success" : status === "em_atraso" || status === "cancelado" ? "bg-destructive/10 text-destructive" : "";
  return <Badge variant="secondary" className={cls}>{CREDIT_FINANCIAL_LABEL[status]}</Badge>;
}

function Kpi({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className={`rounded-xl border p-4 ${highlight ? "border-gold/40 bg-gold-soft" : "bg-card"}`}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-display text-xl font-semibold">{value}</p>
    </div>
  );
}
