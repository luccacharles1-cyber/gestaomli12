import { useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, CalendarClock, CheckCircle2, Clock, CreditCard, FileText, Loader2, Plus, ShieldCheck, Smartphone, TrendingUp, UserPlus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { formatBRL, formatCents } from "@/lib/money";
import { formatDateTime, todayISO } from "@/lib/format";
import { PAYMENT_LABEL, STATUS_LABEL, nextStepText, type MdmPayment, type MdmSubscription } from "@/lib/mdm";
import { ACTIVITY_LABEL, billingSummary, hint, slots } from "@/lib/mdm-dashboard";
import type { Perms } from "@/lib/store-context";
import { EnrollmentBadge, day, useMdmRegistry, type Registry } from "./shared";
import { RegistrationDialog } from "./RegistrationDialog";
import { ClientProfileDialog, ClientsTab } from "./ClientsTab";
import { PhoneDetailDialog, PhonesTab } from "./PhonesTab";

const TABS = { geral: "Visão geral", telefones: "Telefones", clientes: "Clientes", financeiro: "Financeiro MDM", plano: "Meu plano" } as const;
type Tab = keyof typeof TABS;

/** Dashboard do lojista após a contratação. Status financeiro e ativação técnica aparecem separados. */
export function MdmDashboard({ storeId, sub, payments, perms, checkout, planTab }: {
  storeId: string; sub: MdmSubscription; payments: MdmPayment[]; perms: Perms; checkout: boolean; planTab: ReactNode;
}) {
  const [tab, setTab] = useState<Tab>("geral");
  const [register, setRegister] = useState(false);
  const [phone, setPhone] = useState<string | null>(null);
  const [client, setClient] = useState<string | null>(null);
  const reg = useMdmRegistry(storeId);
  const canEdit = perms.mdmClients;
  const active = sub.status === "ativa";

  const freePhones = useMemo(() => {
    if (!reg.data) return [];
    const busy = new Set(reg.data.contracts.filter((c) => c.status === "ativo").map((c) => c.phone_id));
    return reg.data.phones.filter((p) => !busy.has(p.id));
  }, [reg.data]);

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-gold-soft px-3 py-1 text-xs font-semibold text-gold"><ShieldCheck className="h-3.5 w-3.5" />MDM</span>
          <h1 className="mt-2 font-display text-2xl font-bold sm:text-3xl">MDM da loja</h1>
          <p className="text-sm text-muted-foreground">{sub.plan_name} · até {sub.device_limit} telefones</p>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          <Badge variant="outline" className="border-gold/50">Pagamento: {PAYMENT_LABEL[sub.payment_status]}</Badge>
          <Badge variant={active ? "secondary" : "outline"}>Ativação: {STATUS_LABEL[sub.status]}</Badge>
        </div>
      </header>

      {sub.status === "aguardando_ativacao" ? (
        <Banner icon={<Loader2 className="h-5 w-5 animate-spin text-gold" />} title="Estamos ativando seu MDM">
          Pagamento confirmado. A equipe está preparando o serviço com o fornecedor. Enquanto isso você já pode cadastrar clientes e iPhones; a inscrição dos telefones abre quando a ativação terminar.
        </Banner>
      ) : !active ? (
        <Banner icon={<Clock className="h-5 w-5 text-gold" />} title={STATUS_LABEL[sub.status]}>{nextStepText(sub)}</Banner>
      ) : null}

      <nav className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1" aria-label="Seções do MDM">
        {(Object.keys(TABS) as Tab[]).map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={cn("whitespace-nowrap rounded-lg border px-3 py-2 text-sm transition-colors", tab === t ? "border-gold bg-gold text-gold-foreground font-semibold" : "bg-card hover:border-gold/50")}>
            {TABS[t]}
          </button>
        ))}
      </nav>

      {tab === "plano" ? planTab : reg.isLoading ? (
        <div className="grid min-h-[30vh] place-items-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : reg.error || !reg.data ? (
        <div className="rounded-xl border bg-card p-6 text-center text-sm">
          <p className="font-semibold">Não foi possível carregar os dados do MDM.</p>
          <p className="text-muted-foreground">{(reg.error as Error | null)?.message}</p>
          <Button className="mt-3" onClick={() => reg.refetch()}>Tentar novamente</Button>
        </div>
      ) : tab === "geral" ? (
        <Overview sub={sub} reg={reg.data} payments={payments} canEdit={canEdit} onNew={() => setRegister(true)} onTab={setTab} onPhone={setPhone} />
      ) : tab === "telefones" ? (
        <PhonesTab storeId={storeId} reg={reg.data} canEdit={canEdit} onNew={() => setRegister(true)} onOpen={setPhone} />
      ) : tab === "clientes" ? (
        <ClientsTab storeId={storeId} canEdit={canEdit} onNew={() => setRegister(true)} onOpenPhone={setPhone} />
      ) : (
        <Finance sub={sub} payments={payments} checkout={checkout} />
      )}

      {register && reg.data && <RegistrationDialog storeId={storeId} phones={freePhones} onClose={() => setRegister(false)} />}
      {phone && <PhoneDetailDialog phoneId={phone} storeId={storeId} canEdit={canEdit} canRemote={perms.mdmRemote} subActive={active}
        onClose={() => setPhone(null)} onOpenClient={(id) => { setPhone(null); setClient(id); }} />}
      {client && <ClientProfileDialog clientId={client} storeId={storeId} canEdit={canEdit} onClose={() => setClient(null)} onOpenPhone={(id) => { setClient(null); setPhone(id); }} />}
    </div>
  );
}

function Banner({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 rounded-xl border border-gold/40 bg-gold-soft/40 p-4 text-sm">
      {icon}
      <div><p className="font-semibold">{title}</p><p className="mt-0.5 text-muted-foreground">{children}</p></div>
    </div>
  );
}

function Card({ label, value, hint: h, icon, tone }: { label: string; value: ReactNode; hint?: string | undefined; icon: ReactNode; tone?: "warn" | "bad" | undefined }) {
  return (
    <div className={cn("rounded-xl border bg-card p-4", tone === "warn" && "border-gold/60", tone === "bad" && "border-destructive/60")}>
      <div className="flex items-center justify-between text-muted-foreground"><p className="text-xs uppercase tracking-wider">{label}</p>{icon}</div>
      <p className="mt-1 font-display text-xl font-bold tabular-nums">{value}</p>
      {h && <p className="mt-0.5 text-xs text-muted-foreground">{h}</p>}
    </div>
  );
}

function Overview({ sub, reg, payments, canEdit, onNew, onTab, onPhone }: {
  sub: MdmSubscription; reg: Registry; payments: MdmPayment[]; canEdit: boolean; onNew: () => void; onTab: (t: Tab) => void; onPhone: (id: string) => void;
}) {
  const today = todayISO();
  const s = slots(reg.phones, sub.device_limit, sub.devices_enrolled);
  const bill = billingSummary(payments.filter((p) => p.subscription_id === sub.id), today);
  const next = bill.nextDue ?? sub.next_charge_date;
  const active = sub.status === "ativa";
  const pending = reg.phones.filter((p) => p.enrollment_status === "pendente");
  const failed = reg.phones.filter((p) => p.enrollment_status === "falha");
  const clientOf = new Map(reg.contracts.filter((c) => c.status === "ativo").map((c) => [c.phone_id, c.client_id]));

  const alerts: Array<{ tone: "warn" | "bad"; text: string }> = [];
  if (s.over) alerts.push({ tone: "bad", text: `${s.used} telefones ocupam vagas, acima do limite de ${sub.device_limit}. Aumente o plano.` });
  else if (s.near) alerts.push({ tone: "warn", text: `Capacidade quase no limite: ${s.free} vaga(s) livre(s).` });
  if (pending.length) alerts.push({ tone: "warn", text: `${pending.length} inscrição(ões) aguardando confirmação do fornecedor ou da equipe MLI.` });
  if (failed.length) alerts.push({ tone: "bad", text: `${failed.length} telefone(s) com falha na inscrição. Veja os detalhes ou fale com o suporte.` });
  if (bill.overdueCents > 0) alerts.push({ tone: "bad", text: `Cobrança do MDM vencida: ${formatCents(bill.overdueCents)}. Nenhum telefone é bloqueado automaticamente por isso.` });
  else if (bill.openCents > 0) alerts.push({ tone: "warn", text: `Cobrança do MDM em aberto: ${formatCents(bill.openCents)}${next ? `, vence em ${day(next)}` : ""}.` });
  if (sub.payment_status === "falhou") alerts.push({ tone: "bad", text: "O último pagamento do MDM não foi aprovado." });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        {canEdit && <Button onClick={onNew}><UserPlus className="h-4 w-4" />Cadastrar cliente</Button>}
        {canEdit && <Button variant="outline" onClick={onNew}><Plus className="h-4 w-4" />Adicionar iPhone</Button>}
        <Button variant="outline" onClick={() => onTab("financeiro")}><FileText className="h-4 w-4" />Ver faturas</Button>
        <Button variant="outline" onClick={() => onTab("plano")}><TrendingUp className="h-4 w-4" />Aumentar plano</Button>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card label="Plano contratado" value={sub.plan_name} icon={<ShieldCheck className="h-4 w-4 text-gold" />} />
        <Card label="Capacidade total" value={`${sub.device_limit} telefones`} icon={<Smartphone className="h-4 w-4" />} />
        <Card label="Telefones gerenciados" value={active ? s.managed : "—"} hint={active ? (sub.devices_enrolled != null ? `Fornecedor informa ${sub.devices_enrolled}` : "Confirmados pelo fornecedor ou pela equipe") : "Aguardando ativação"} icon={<CheckCircle2 className="h-4 w-4" />} />
        <Card label="Inscrições pendentes" value={s.pending} hint="Ocupam vaga até a confirmação" icon={<Clock className="h-4 w-4" />} tone={s.pending ? "warn" : undefined} />
        <Card label="Vagas disponíveis" value={s.free} hint={`${s.used} de ${sub.device_limit} em uso`} icon={<Users className="h-4 w-4" />} tone={s.over ? "bad" : s.near ? "warn" : undefined} />
        <Card label="Mensalidade do MDM" value={formatBRL(sub.monthly_price)} icon={<CreditCard className="h-4 w-4" />} />
        <Card label="Valor em aberto" value={bill.openCents ? formatCents(bill.openCents) : "R$ 0,00"} hint={payments.length ? undefined : "Nenhuma cobrança lançada"} icon={<AlertTriangle className="h-4 w-4" />} tone={bill.overdueCents ? "bad" : bill.openCents ? "warn" : undefined} />
        <Card label="Próximo vencimento" value={next ? day(next) : "—"} hint={next ? undefined : "Ainda não informado"} icon={<CalendarClock className="h-4 w-4" />} />
      </div>

      <div className="rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between text-sm"><span>Uso da capacidade</span><span className="tabular-nums text-muted-foreground">{s.used}/{sub.device_limit}</span></div>
        <Progress value={s.pct} className="mt-2" aria-label="Uso da capacidade" />
        <p className="mt-2 text-xs text-muted-foreground">Ocupam vaga: telefones gerenciados e inscrições pendentes. Cadastros locais, falhas e encerrados não ocupam.</p>
      </div>

      {alerts.length > 0 && (
        <ul className="space-y-2">
          {alerts.map((a) => (
            <li key={a.text} className={cn("flex gap-2 rounded-lg border p-3 text-sm", a.tone === "bad" ? "border-destructive/50 bg-destructive/5" : "border-gold/50 bg-gold-soft/30")}>
              <AlertTriangle className={cn("mt-0.5 h-4 w-4 shrink-0", a.tone === "bad" ? "text-destructive" : "text-gold")} />{a.text}
            </li>
          ))}
        </ul>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-xl border bg-card p-4">
          <div className="mb-2 flex items-center justify-between"><h2 className="font-semibold">Últimos telefones cadastrados</h2><Button size="sm" variant="ghost" onClick={() => onTab("telefones")}>Ver todos</Button></div>
          {reg.phones.length === 0 ? <p className="text-sm text-muted-foreground">Nenhum telefone cadastrado ainda.</p> : (
            <ul className="divide-y text-sm">
              {reg.phones.slice(0, 5).map((p) => (
                <li key={p.id}><button className="flex w-full items-center justify-between gap-2 py-2 text-left" onClick={() => onPhone(p.id)}>
                  <span className="min-w-0"><span className="font-medium">{p.model}</span><span className="block truncate text-xs text-muted-foreground">{clientOf.get(p.id) ? reg.clientName.get(clientOf.get(p.id)!) : "Sem vínculo ativo"} · {hint(p.serial_number, p.imei1)}</span></span>
                  <EnrollmentBadge status={p.enrollment_status} />
                </button></li>
              ))}
            </ul>
          )}
        </section>
        <section className="rounded-xl border bg-card p-4">
          <h2 className="mb-2 font-semibold">Últimas atividades</h2>
          {reg.activity.length === 0 ? <p className="text-sm text-muted-foreground">Sem atividades ainda.</p> : (
            <ul className="divide-y text-sm">
              {reg.activity.slice(0, 8).map((a) => (
                <li key={a.id} className="py-2">{ACTIVITY_LABEL[a.action] ?? a.action}
                  {a.entity === "cliente" && reg.clientName.get(a.entity_id) ? ` · ${reg.clientName.get(a.entity_id)}` : a.entity === "telefone" && a.note && !a.note.startsWith("Informado") ? ` · ${a.note}` : ""}
                  <span className="block text-xs text-muted-foreground">{formatDateTime(a.created_at)}</span></li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

const PAY_STATUS: Record<MdmPayment["status"], string> = { pendente: "Em aberto", pago: "Pago", falhou: "Não aprovado", estornado: "Estornado", cancelado: "Cancelada" };

/** O que a loja paga pelo serviço de MDM. Parcelas dos clientes pelos iPhones ficam em Vendas/Financeiro. */
function Finance({ sub, payments, checkout }: { sub: MdmSubscription; payments: MdmPayment[]; checkout: boolean }) {
  const today = todayISO();
  const mine = payments.filter((p) => p.subscription_id === sub.id);
  const bill = billingSummary(mine, today);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card label="Mensalidade contratada" value={formatBRL(sub.monthly_price)} icon={<CreditCard className="h-4 w-4" />} />
        <Card label="Valor em aberto" value={formatCents(bill.openCents)} icon={<AlertTriangle className="h-4 w-4" />} tone={bill.overdueCents ? "bad" : bill.openCents ? "warn" : undefined} hint={bill.overdueCents ? `${formatCents(bill.overdueCents)} vencido` : undefined} />
        <Card label="Total pago" value={formatCents(bill.paidCents)} icon={<CheckCircle2 className="h-4 w-4" />} />
        <Card label="Próximo vencimento" value={bill.nextDue ?? sub.next_charge_date ? day(bill.nextDue ?? sub.next_charge_date) : "—"} hint={bill.nextDue ?? sub.next_charge_date ? undefined : "Ainda não informado"} icon={<CalendarClock className="h-4 w-4" />} />
      </div>
      {!checkout && (
        <p className="rounded-lg border border-gold/40 bg-gold-soft/30 p-3 text-sm">Pagamento online ainda não disponível. A equipe MLI envia os dados de pagamento e confirma aqui quando o valor for recebido; voltar de uma página de pagamento nunca confirma pagamento.</p>
      )}
      <section className="rounded-xl border bg-card">
        <h2 className="border-b p-3 font-semibold">Faturas do MDM</h2>
        {mine.length === 0 ? <p className="p-4 text-sm text-muted-foreground">Nenhuma fatura lançada ainda.</p> : (
          <ul className="divide-y text-sm">
            {mine.map((p) => {
              const overdue = p.status === "pendente" && p.due_date && p.due_date < today;
              return (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <div>
                    <p className="font-medium tabular-nums">{p.amount != null ? formatBRL(p.amount) : "—"}</p>
                    <p className="text-xs text-muted-foreground">{p.due_date ? `Vencimento ${day(p.due_date)}` : `Lançada em ${day(p.created_at)}`}{p.paid_at ? ` · pago em ${day(p.paid_at)}` : ""}{p.period_end ? ` · referente até ${day(p.period_end)}` : ""}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {p.receipt_url && <a href={p.receipt_url} target="_blank" rel="noreferrer" className="text-xs text-gold underline-offset-2 hover:underline">Comprovante</a>}
                    <Badge variant="outline" className={cn(p.status === "pago" && "border-emerald-500/50 text-emerald-600 dark:text-emerald-400", (overdue || p.status === "falhou") && "border-destructive/60 text-destructive", p.status === "pendente" && !overdue && "border-gold/60 text-gold")}>
                      {overdue ? "Vencida" : PAY_STATUS[p.status]}
                    </Badge>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <p className="text-xs text-muted-foreground">Esta área mostra só o que a loja paga pelo serviço de MDM. As parcelas que os clientes pagam pelos iPhones continuam em Vendas e Financeiro e aparecem no cadastro de cada cliente.</p>
    </div>
  );
}
