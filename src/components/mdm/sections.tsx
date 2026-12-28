import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { CheckCircle2, CircleDashed, ExternalLink, Info, ShieldCheck, XCircle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { formatBRL, formatCents } from "@/lib/money";
import { formatDateTime, todayISO } from "@/lib/format";
import type { MdmSettings, MdmSubscription } from "@/lib/mdm";
import type { Perms } from "@/lib/store-context";
import {
  INSTALLMENT_STATE_LABEL, MODALITY_LABEL, delinquency, hint, installmentState, type Installment, type MdmContract, type ModalityFilter,
} from "@/lib/mdm-dashboard";
import { day, rpc, type Registry } from "./shared";

export type FinanceSale = {
  id: string; receipt_number: number | null; total: number | string; amount_received: number | string; status: string; created_at: string;
  client_name: string; phone_model: string; modality: keyof typeof MODALITY_LABEL; credit_id: string | null; credit_status: string | null;
  credit_open: number | string | null;
};
export type MdmFinance =
  | { allowed: false }
  | {
      allowed: true; today: string; received: number | string; receivable: number | string; overdue: number | string; sold: number | string;
      installments: Installment[]; sales: FinanceSale[]; rentals_without_billing: number; links_without_sale: number;
    };

/** Vendas e locações dos clientes ligadas ao MDM (nunca a mensalidade da loja). Só com permissão de financeiro. */
export function useMdmFinance(storeId: string, from: string, to: string, modality: ModalityFilter) {
  return useQuery({
    queryKey: ["mdm-finance", storeId, from, to, modality],
    queryFn: () => rpc<MdmFinance>("mdm_finance", { _store_id: storeId, _from: from, _to: to, _modality: modality || null }),
  });
}

export function InfoTip({ children, label }: { children: ReactNode; label: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="rounded text-muted-foreground hover:text-foreground" aria-label={`Como é calculado: ${label}`}>
          <Info className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 text-xs leading-relaxed">{children}</PopoverContent>
    </Popover>
  );
}

export function Panel({ title, action, children, className }: { title?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-lg border bg-card", className)}>
      {(title || action) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
          {title && <h2 className="text-sm font-semibold">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="p-8 text-center text-sm">
      <p className="font-medium">{title}</p>
      {children && <div className="mt-1 text-muted-foreground">{children}</div>}
    </div>
  );
}

function NoFinance() {
  return <Empty title="Sem permissão para ver o financeiro">Peça ao proprietário a permissão "Ver financeiro" em Configurações → Equipe.</Empty>;
}

const SALE_STATUS: Record<string, string> = { concluida: "Concluída", cancelada: "Cancelada" };

export function SalesSection({ fin, onNew }: { fin: MdmFinance | undefined; onNew: ReactNode }) {
  if (!fin) return <Panel title="Vendas"><Empty title="Carregando…" /></Panel>;
  if (!fin.allowed) return <Panel title="Vendas"><NoFinance /></Panel>;
  return (
    <div className="space-y-3">
      <Panel title="Vendas ligadas a telefones do MDM" action={onNew}>
        {fin.sales.length === 0 ? (
          <Empty title="Nenhuma venda ligada a um telefone do MDM.">
            Registre a venda no PDV (com pagamento no crediário para parcelar) e vincule-a ao cliente e ao iPhone em Contratos.
          </Empty>
        ) : (
          <ul className="divide-y text-sm">
            {fin.sales.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div className="min-w-0">
                  <p className="font-medium">{s.client_name} · {s.phone_model}</p>
                  <p className="text-xs text-muted-foreground">
                    Venda nº {s.receipt_number ?? "—"} · {day(s.created_at)} · {MODALITY_LABEL[s.modality]}
                    {s.credit_id ? ` · crediário ${s.credit_status === "quitado" ? "quitado" : `em aberto ${formatBRL(s.credit_open ?? 0)}`}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="tabular-nums">{formatBRL(s.total)}</span>
                  <Badge variant="outline" className={cn(s.status === "cancelada" && "text-muted-foreground line-through")}>{SALE_STATUS[s.status] ?? s.status}</Badge>
                  <Button size="sm" variant="ghost" asChild><Link to="/app/vendas/$id" params={{ id: s.id }}>Abrir</Link></Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Notes fin={fin} />
    </div>
  );
}

function Notes({ fin }: { fin: Extract<MdmFinance, { allowed: true }> }) {
  if (!fin.rentals_without_billing && !fin.links_without_sale) return null;
  return (
    <ul className="space-y-1 text-xs text-muted-foreground">
      {fin.links_without_sale > 0 && <li>{fin.links_without_sale} venda(s) parcelada(s) sem venda do Gestão vinculada: não entram nos valores até serem vinculadas em Contratos.</li>}
      {fin.rentals_without_billing > 0 && <li>{fin.rentals_without_billing} locação(ões) ativa(s): o Gestão ainda não gera cobrança de locação, então elas não entram nos valores.</li>}
    </ul>
  );
}

export function ContractsSection({ storeId, reg, canEdit, onOpenClient, onOpenPhone, onNew }: {
  storeId: string; reg: Registry; canEdit: boolean; onOpenClient: (id: string) => void; onOpenPhone: (id: string) => void; onNew: ReactNode;
}) {
  const [filter, setFilter] = useState<"ativo" | "encerrado" | "">("ativo");
  const [linking, setLinking] = useState<MdmContract | null>(null);
  const phone = new Map(reg.phones.map((p) => [p.id, p]));
  const list = reg.contracts.filter((c) => !filter || c.status === filter);
  return (
    <Panel
      title="Contratos (vínculos cliente + iPhone)"
      action={
        <div className="flex flex-wrap gap-2">
          <select className="h-9 rounded-md border bg-background px-3 text-sm" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} aria-label="Situação">
            <option value="ativo">Ativos</option><option value="encerrado">Encerrados</option><option value="">Todos</option>
          </select>
          {onNew}
        </div>
      }
    >
      {list.length === 0 ? <Empty title="Nenhum contrato nesta situação." /> : (
        <ul className="divide-y text-sm">
          {list.map((c) => {
            const p = phone.get(c.phone_id);
            return (
              <li key={c.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="font-medium">
                    <button className="hover:underline" onClick={() => onOpenClient(c.client_id)}>{reg.clientName.get(c.client_id) ?? "Cliente"}</button>
                    {" · "}
                    <button className="hover:underline" onClick={() => onOpenPhone(c.phone_id)}>{p ? `${p.model} (${hint(p.serial_number, p.imei1)})` : "iPhone"}</button>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {MODALITY_LABEL[c.modality]}{c.modality_note ? ` (${c.modality_note})` : ""}
                    {c.reference ? ` · Ref. ${c.reference}` : ""} · desde {day(c.delivered_on ?? c.created_at)}
                    {c.status === "encerrado" ? ` · encerrado em ${day(c.ended_at ?? null)}` : ""}
                  </p>
                  {(c.amount != null || c.installments) && (
                    <p className="text-xs text-muted-foreground">
                      Combinado: {c.amount != null ? formatBRL(c.amount) : "—"}
                      {c.down_payment != null ? ` · entrada ${formatBRL(c.down_payment)}` : ""}
                      {c.installments ? ` · ${c.installments}x${c.installment_value != null ? ` de ${formatBRL(c.installment_value)}` : ""}` : ""}
                      {c.first_due_date ? ` · 1º venc. ${day(c.first_due_date)}` : ""}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className={c.status === "ativo" ? "border-gold/60 text-gold" : "text-muted-foreground"}>{c.status === "ativo" ? "Ativo" : "Encerrado"}</Badge>
                  {c.sale_id ? (
                    <Button size="sm" variant="ghost" asChild><Link to="/app/vendas/$id" params={{ id: c.sale_id }}>Ver venda</Link></Button>
                  ) : c.status === "ativo" && canEdit && c.modality !== "locacao" ? (
                    <Button size="sm" variant="outline" onClick={() => setLinking(c)}>Vincular venda</Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
        Valores combinados são informativos. Cobranças e parcelas vêm da venda registrada no PDV (crediário), sem lançamento duplicado.
      </p>
      {linking && <LinkSaleDialog storeId={storeId} contract={linking} clientName={reg.clientName.get(linking.client_id) ?? ""} onClose={() => setLinking(null)} />}
    </Panel>
  );
}

function LinkSaleDialog({ storeId, contract, clientName, onClose }: { storeId: string; contract: MdmContract; clientName: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [sale, setSale] = useState("");
  const [busy, setBusy] = useState(false);
  const { data = [], isLoading } = useQuery({
    queryKey: ["mdm-client-sales", contract.client_id],
    queryFn: async () => (await supabase.from("sales").select("id, receipt_number, total, created_at, status").eq("client_id", contract.client_id).order("created_at", { ascending: false }).limit(20)).data ?? [],
  });
  async function save() {
    setBusy(true);
    try {
      await rpc("mdm_link_sale", { _contract_id: contract.id, _sale_id: sale });
      toast.success("Venda vinculada. Parcelas e recebimentos passam a aparecer no MDM.");
      await Promise.all([qc.invalidateQueries({ queryKey: ["mdm-registry", storeId] }), qc.invalidateQueries({ queryKey: ["mdm-finance", storeId] })]);
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Vincular venda</DialogTitle>
          <DialogDescription>Vendas do Gestão de {clientName}. Nenhuma cobrança nova é criada.</DialogDescription>
        </DialogHeader>
        {isLoading ? <p className="text-sm text-muted-foreground">Carregando…</p> : data.length === 0 ? (
          <p className="text-sm text-muted-foreground">Este cliente ainda não tem venda no Gestão. Registre a venda em Nova venda e volte aqui.</p>
        ) : (
          <select className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={sale} onChange={(e) => setSale(e.target.value)} aria-label="Venda">
            <option value="">Escolha a venda…</option>
            {data.map((s) => <option key={s.id} value={s.id}>Nº {s.receipt_number ?? "—"} · {day(s.created_at)} · {formatBRL(s.total)}{s.status !== "concluida" ? ` (${s.status})` : ""}</option>)}
          </select>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Voltar</Button>
          {data.length === 0 ? <Button asChild><Link to="/app/vendas/nova">Nova venda</Link></Button>
            : <Button disabled={!sale || busy} onClick={save}>{busy ? "Salvando…" : "Vincular"}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function InstallmentsSection({ fin, actions }: { fin: MdmFinance | undefined; actions?: (i: Installment) => ReactNode }) {
  const [state, setState] = useState<"" | "atrasada" | "vence_hoje" | "em_dia">("");
  const today = todayISO();
  if (!fin) return <Panel title="Parcelas"><Empty title="Carregando…" /></Panel>;
  if (!fin.allowed) return <Panel title="Parcelas"><NoFinance /></Panel>;
  const list = fin.installments.filter((i) => !state || installmentState(i, today) === state);
  return (
    <div className="space-y-3">
      <Panel
        title="Parcelas em aberto"
        action={
          <select className="h-9 rounded-md border bg-background px-3 text-sm" value={state} onChange={(e) => setState(e.target.value as typeof state)} aria-label="Situação">
            <option value="">Todas</option><option value="atrasada">Em atraso</option><option value="vence_hoje">Vence hoje</option><option value="em_dia">A vencer</option>
          </select>
        }
      >
        {list.length === 0 ? <Empty title="Nenhuma parcela em aberto.">As parcelas vêm do crediário das vendas vinculadas aos telefones do MDM.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground"><tr className="border-b">
                <th className="px-4 py-2.5 font-medium">Cliente</th><th className="px-4 py-2.5 font-medium">iPhone</th><th className="px-4 py-2.5 font-medium">Parcela</th>
                <th className="px-4 py-2.5 font-medium">Vencimento</th><th className="px-4 py-2.5 text-right font-medium">Saldo</th><th className="px-4 py-2.5 font-medium">Situação</th><th className="px-4 py-2.5" />
              </tr></thead>
              <tbody className="divide-y">
                {list.map((i) => {
                  const st = installmentState(i, today);
                  return (
                    <tr key={i.id}>
                      <td className="px-4 py-2.5">{i.client_name}</td>
                      <td className="px-4 py-2.5">{i.phone_model}</td>
                      <td className="px-4 py-2.5 tabular-nums">{i.number}ª{i.status === "parcial" ? ` · pago ${formatBRL(i.paid)} de ${formatBRL(i.amount)}` : ""}</td>
                      <td className="px-4 py-2.5 tabular-nums">{day(i.due_date)}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{formatBRL(i.open)}</td>
                      <td className="px-4 py-2.5"><Badge variant="outline" className={cn(st === "atrasada" && "border-destructive/60 text-destructive", st === "vence_hoje" && "border-gold/60 text-gold")}>{INSTALLMENT_STATE_LABEL[st]}</Badge></td>
                      <td className="px-4 py-2.5"><div className="flex justify-end gap-1">{actions?.(i)}<Button size="sm" variant="ghost" asChild><Link to="/app/financeiro/crediario/$id" params={{ id: i.credit_id }}>Receber</Link></Button></div></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <p className="text-xs text-muted-foreground">Recebimentos, estornos e renegociações são feitos no crediário do Financeiro, que já registra o caixa. O MDM só mostra.</p>
      <Notes fin={fin} />
    </div>
  );
}

export function DelinquencySection({ fin, actions, badge }: { fin: MdmFinance | undefined; actions?: (i: Installment) => ReactNode; badge?: (days: number, i: Installment) => ReactNode }) {
  const today = todayISO();
  if (!fin) return <Panel title="Inadimplência"><Empty title="Carregando…" /></Panel>;
  if (!fin.allowed) return <Panel title="Inadimplência"><NoFinance /></Panel>;
  const list = delinquency(fin.installments, today);
  const total = list.reduce((a, d) => a + d.cents, 0);
  const oldest = (clientId: string, render?: (i: Installment) => ReactNode) => {
    const i = fin.installments.filter((x) => x.client_id === clientId).sort((a, b) => a.due_date.localeCompare(b.due_date) || a.number - b.number)[0];
    return i && render?.(i);
  };
  return (
    <div className="space-y-3">
      <Panel title="Clientes com parcelas vencidas" action={<span className="text-sm tabular-nums">{list.length} cliente(s) · {formatCents(total)}</span>}>
        {list.length === 0 ? <Empty title="Nenhuma parcela vencida." /> : (
          <ul className="divide-y text-sm">
            {list.map((d) => (
              <li key={d.client_id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div>
                  <p className="flex flex-wrap items-center gap-2 font-medium">{d.client_name}{badge && oldest(d.client_id, (i) => badge(d.days, i))}</p>
                  <p className="text-xs text-muted-foreground">{d.count} parcela(s) · vencida desde {day(d.oldest)} ({d.days} dia{d.days === 1 ? "" : "s"})</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {oldest(d.client_id, actions)}
                  <span className="tabular-nums text-destructive">{formatCents(d.cents)}</span>
                  {d.credit_ids.map((id) => <Button key={id} size="sm" variant="ghost" asChild><Link to="/app/financeiro/crediario/$id" params={{ id }}>Crediário</Link></Button>)}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <p className="rounded-lg border p-3 text-xs text-muted-foreground">
        Inadimplência nunca dispara bloqueio, apagamento ou remoção do gerenciamento. Bloquear ou desbloquear um iPhone é sempre pedido por uma pessoa com permissão, no cadastro do telefone.
      </p>
    </div>
  );
}

type Server = { checkout: boolean; paymentWebhook: boolean; vendor: string | null } | undefined;
function Row({ ok, title, children }: { ok: boolean | null; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3 px-4 py-3 text-sm">
      {ok === true ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" /> : ok === false ? <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" /> : <CircleDashed className="mt-0.5 h-4 w-4 shrink-0 text-gold" />}
      <div><p className="font-medium">{title}</p><p className="text-muted-foreground">{children}</p></div>
    </li>
  );
}

export function IntegrationsSection({ sub, server, providerOrgId }: { sub: MdmSubscription | null; server: Server; providerOrgId?: string | null }) {
  return (
    <Panel title="Integrações">
      <ul className="divide-y">
        <Row ok={server?.vendor ? true : false} title="Fornecedor de MDM">
          {server?.vendor ? `Conectado: ${server.vendor}.` : "Nenhum fornecedor integrado ainda. O status dos telefones é confirmado pela equipe MLI."}
          {(sub?.provider_org_id ?? providerOrgId) ? " Organização da loja vinculada." : ""}
        </Row>
        <Row ok={sub?.devices_synced_at ? true : null} title="Sincronização de aparelhos">
          {sub?.devices_synced_at ? `Última sincronização ${formatDateTime(sub.devices_synced_at)} (${sub.devices_source === "fornecedor" ? "fornecedor" : "equipe"}): ${sub.devices_enrolled ?? 0} aparelho(s).` : "Aguardando sincronização."}
        </Row>
        {sub && (
          <>
            <Row ok={server?.checkout ? true : false} title="Pagamento online da mensalidade">
              {server?.checkout ? "Disponível." : "Ainda não disponível: a equipe combina o pagamento e confirma aqui."}
            </Row>
            <Row ok={server?.paymentWebhook ? true : false} title="Confirmação automática de pagamento">
              {server?.paymentWebhook ? "Ativa (aviso assinado do provedor)." : "Não configurada. Voltar de uma página de pagamento nunca confirma pagamento."}
            </Row>
          </>
        )}
        <Row ok={null} title="Bloquear e desbloquear iPhone">
          Em cada telefone, para quem tem permissão, com a NinjaOne vinculada e a política de bloqueio configurada em Restrições do iPhone. Localização e remoção não estão disponíveis.
        </Row>
      </ul>
    </Panel>
  );
}

export function SettingsSection({ perms, settings, support }: { perms: Perms; settings: MdmSettings | null; support: ReactNode }) {
  const items: Array<[string, boolean]> = [
    ["Contratar, mudar ou cancelar o plano", perms.manageTeam],
    ["Cadastrar e editar clientes, fiadores e iPhones", perms.mdmClients],
    ["Ver CPF completo, nascimento e endereço", perms.mdmFullData],
    ["Ver valores, parcelas e inadimplência", perms.viewFinance],
    ["Bloquear e desbloquear iPhone", perms.mdmRemote],
  ];
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Panel title="Suas permissões no MDM" action={perms.manageTeam ? <Button size="sm" variant="ghost" asChild><Link to="/app/configuracoes">Equipe <ExternalLink className="h-3.5 w-3.5" /></Link></Button> : undefined}>
        <ul className="divide-y text-sm">
          {items.map(([label, ok]) => (
            <li key={label} className="flex items-center justify-between gap-2 px-4 py-2.5">
              {label}
              <span className={ok ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}>{ok ? "Permitido" : "Sem permissão"}</span>
            </li>
          ))}
        </ul>
        <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">As permissões de cada pessoa são definidas pelo proprietário em Configurações → Equipe.</p>
      </Panel>
      <Panel title="Ativação dos aparelhos" action={support}>
        <div className="space-y-2 p-4 text-sm">
          {settings?.activation_guide ? <p className="whitespace-pre-wrap text-muted-foreground">{settings.activation_guide}</p>
            : <p className="text-muted-foreground">As orientações de ativação serão publicadas pela equipe quando o fluxo do fornecedor for confirmado. Não altere os aparelhos antes disso.</p>}
          <p className="flex gap-2 text-xs text-muted-foreground"><ShieldCheck className="h-4 w-4 shrink-0 text-gold" />Nunca peça a senha da Conta Apple nem dados de acesso dos clientes. CPF aparece mascarado nas listas.</p>
        </div>
      </Panel>
    </div>
  );
}

export type Guarantor = { id: string; name: string; cpf_masked: string | null; whatsapp: string | null; created_at: string; anonymized: boolean; contracts: number; active: number; clients: Array<{ id: string; name: string }> | null };
export function GuarantorsList({ storeId, onOpenClient }: { storeId: string; onOpenClient: (id: string) => void }) {
  const { data = [], isLoading, error } = useQuery({ queryKey: ["mdm-guarantors", storeId], queryFn: () => rpc<Guarantor[]>("mdm_guarantors_list", { _store_id: storeId }) });
  return (
    <Panel title="Fiadores">
      {isLoading ? <Empty title="Carregando…" /> : error ? <Empty title="Não foi possível carregar os fiadores.">{(error as Error).message}</Empty> : data.length === 0 ? <Empty title="Nenhum fiador cadastrado." /> : (
        <ul className="divide-y text-sm">
          {data.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div>
                <p className="font-medium">{g.anonymized ? "Fiador anonimizado" : g.name}</p>
                <p className="text-xs text-muted-foreground">{g.cpf_masked ?? "Sem CPF"} · {g.active} vínculo(s) ativo(s) de {g.contracts}</p>
              </div>
              <div className="flex flex-wrap gap-1">
                {(g.clients ?? []).map((c) => <Button key={c.id} size="sm" variant="ghost" onClick={() => onOpenClient(c.id)}>{c.name}</Button>)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

