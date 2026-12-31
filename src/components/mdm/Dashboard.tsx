import { useMemo, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, ArrowLeft, Clock, Loader2, Plus, Search, ShieldCheck, ShoppingCart, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { formatBRL, formatCents } from "@/lib/money";
import { todayISO } from "@/lib/format";
import { PAYMENT_LABEL, STATUS_LABEL, nextStepText, termsReady, type MdmPayment, type MdmSubscription, expiryNotice, hasAccess } from "@/lib/mdm";
import {
  MODALITY_FILTER_LABEL, PERIOD_LABEL, billingSummary, nextInstallmentByPhone, periodRange, slots, type ModalityFilter, type PeriodKey,
} from "@/lib/mdm-dashboard";
import { useStore } from "@/lib/store-context";
import { day, useMdmRegistry } from "./shared";
import { RegistrationDialog } from "./RegistrationDialog";
import { ClientProfileDialog, ClientsTab } from "./ClientsTab";
import { PhoneDetailDialog, PhonesTab } from "./PhonesTab";
import { PayBox, SetupBox } from "./PayBox";
import { ConcludeDialog, Panel as PlanPanel, SupportButton, type Data } from "./plans";
import { priceLabel } from "@/lib/mdm-packages";
import { PaybackCalculator } from "./PaybackCalculator";
import { BillingSettings, BlockBadge, ChargeActions } from "./Billing";
import { CourtesyNotice, TechnicalSettings } from "./Courtesy";
import { NinjaOnePanel } from "./NinjaOne";
import { RestrictionsButton } from "./Restrictions";
import {
  ContractsSection, DelinquencySection, Empty, GuarantorsList, InfoTip, InstallmentsSection, IntegrationsSection, Panel, SalesSection,
  SettingsSection, useMdmFinance, type MdmFinance,
} from "./sections";
import { safeHref } from "@/lib/safe-url";

export const SECTIONS = {
  geral: "Visão geral",
  telefones: "Telefones",
  clientes: "Clientes e fiadores",
  vendas: "Vendas",
  contratos: "Contratos",
  parcelas: "Parcelas",
  inadimplencia: "Inadimplência",
  calculadora: "Calculadora",
  integracoes: "Integrações",
  mensalidade: "Minha mensalidade",
  configuracoes: "Configurações",
} as const;
export type Section = keyof typeof SECTIONS;
type Server = { checkout: boolean; paymentWebhook: boolean; vendor: string | null } | undefined;

/** Dashboard do MDM (pagamento confirmado, ou cortesia do proprietário decidida no banco). Antes do pagamento só mostra "Meu plano MDM":
 *  os cadastros são recusados pelo banco (mdm_access_ok). Em cortesia, `sub` é null: sem plano, mensalidade ou avisos de cobrança. */
export function MdmDashboard({ data, sub, section: wanted, onSection, server, returned }: {
  data: Data; sub: MdmSubscription | null; section: Section; onSection: (s: Section) => void; server: Server; returned: boolean;
}) {
  const locked = !!sub && !hasAccess(sub);
  const section: Section = locked ? "mensalidade" : wanted;
  const { store, perms } = useStore();
  const storeId = store.id;
  const [register, setRegister] = useState(false);
  const [conclude, setConclude] = useState(false);
  const [phone, setPhone] = useState<string | null>(null);
  const [client, setClient] = useState<string | null>(null);
  const [period, setPeriod] = useState<PeriodKey>("mes");
  const [modality, setModality] = useState<ModalityFilter>("");
  const [q, setQ] = useState("");
  const today = todayISO();
  const range = periodRange(period, today);
  const reg = useMdmRegistry(storeId);
  const fin = useMdmFinance(storeId, range.from, range.to, modality);
  const canEdit = perms.mdmClients;
  const free = sub === null;
  const active = free || sub.status === "ativa";
  const use = slots(reg.data?.phones ?? [], sub?.device_limit ?? 0, sub?.devices_enrolled ?? null);
  const payments = sub ? data.payments.filter((p) => p.subscription_id === sub.id) : [];
  const next = useMemo(() => (fin.data?.allowed ? nextInstallmentByPhone(fin.data.installments) : null), [fin.data]);
  const freePhones = useMemo(() => {
    if (!reg.data) return [];
    const busy = new Set(reg.data.contracts.filter((c) => c.status === "ativo").map((c) => c.phone_id));
    return reg.data.phones.filter((p) => !busy.has(p.id));
  }, [reg.data]);
  const canConclude = !!sub && perms.manageTeam && sub.status === "iniciada";

  const go = (s: Section) => {
    onSection(s);
    if (typeof window !== "undefined") window.scrollTo({ top: 0 });
  };
  const newSale = (
    <Button size="sm" variant="outline" asChild>
      <Link to="/app/vendas/nova"><ShoppingCart className="h-4 w-4" />Nova venda</Link>
    </Button>
  );
  // Mesmo acesso do vínculo NinjaOne: só na cortesia (o banco confere de novo em cada função).
  const restrictions = free ? <RestrictionsButton storeId={storeId} /> : null;
  const addButton = canEdit ? (
    <Button size="sm" className="bg-gold text-gold-foreground hover:bg-gold/90" onClick={() => setRegister(true)}><Plus className="h-4 w-4" />Novo cadastro</Button>
  ) : null;

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      {/* Faixa do plano */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-4 py-2.5 text-sm">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <ShieldCheck className="h-4 w-4 shrink-0 text-gold" />
          <span className="font-medium">{store.name || "Minha loja"}</span>
          <span className="text-muted-foreground">·</span>
          {sub ? (
            <>
              <span>Plano {sub.plan_name} · <span className="tabular-nums">{reg.data ? use.used : "—"} de {sub.device_limit}</span> telefones</span>
              <StateBadge sub={sub} />
            </>
          ) : (
            <>
              <span>Acesso de cortesia · <span className="tabular-nums">{reg.data ? use.used : "—"}</span> telefone(s) inscritos ou pendentes</span>
              <Badge variant="outline" className="ml-1 border-emerald-500/50 font-normal text-emerald-600 dark:text-emerald-400">Cortesia</Badge>
            </>
          )}
        </div>
        {sub && <Link to="/app/mdm/planos" className="text-sm font-medium text-gold hover:underline">Gerenciar plano</Link>}
      </div>

      {sub && <StatusBanner sub={sub} canConclude={canConclude} canManage={perms.manageTeam} termsOk={termsReady(data.settings)} onConclude={() => setConclude(true)} onBills={() => go("mensalidade")} />}

      {/* Menu interno do MDM (o menu principal do app continua na lateral para voltar aos outros módulos) */}
      {!locked && <nav className="-mx-1 flex gap-1 overflow-x-auto border-b px-1" aria-label="Seções do MDM">
        {(Object.keys(SECTIONS) as Section[]).map((s) => (free && s === "mensalidade" ? null :
          <button key={s} onClick={() => go(s)} aria-current={section === s ? "page" : undefined}
            className={cn("-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors",
              section === s ? "border-gold font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
            {s === "mensalidade" ? "Meu plano MDM" : SECTIONS[s]}
          </button>
        ))}
      </nav>}

      {free && (section === "mensalidade" || section === "integracoes") ? (
        <div className="space-y-4">
          <NinjaOnePanel storeId={storeId} />
          <IntegrationsSection sub={null} server={server} providerOrgId={data.access.provider_org_id ?? null} />
          <TechnicalSettings storeId={storeId} access={data.access} />
          <CourtesyNotice />
        </div>
      ) : sub && section === "mensalidade" ? (
        <div className="space-y-4">
          <Mensalidade sub={sub} payments={payments} checkout={!!server?.checkout} canManage={perms.manageTeam} returned={returned} canConclude={canConclude} termsOk={termsReady(data.settings)} onConclude={() => setConclude(true)} />
          <PlanPanel sub={sub} data={data} canManage={perms.manageTeam} />
        </div>
      ) : section === "integracoes" ? (
        <IntegrationsSection sub={sub} server={server} />
      ) : section === "configuracoes" ? (
        <SettingsSection perms={perms} settings={data.settings} support={<SupportButton settings={data.settings} />} />
      ) : section === "vendas" ? (
        <div className="space-y-3"><Filters period={period} setPeriod={setPeriod} modality={modality} setModality={setModality} /><SalesSection fin={fin.data} onNew={newSale} /></div>
      ) : section === "parcelas" ? (
        <div className="space-y-3"><Filters modality={modality} setModality={setModality} /><InstallmentsSection fin={fin.data} actions={(i) => <ChargeActions i={i} />} /></div>
      ) : section === "inadimplencia" ? (
        <div className="space-y-3"><Filters modality={modality} setModality={setModality} /><DelinquencySection fin={fin.data} actions={(i) => <ChargeActions i={i} />} badge={(d, i) => <BlockBadge days={d} i={i} />} /><BillingSettings /></div>
      ) : section === "calculadora" ? (
        <PaybackCalculator storeId={storeId} reg={reg.data} canCosts={perms.viewCosts} />
      ) : reg.isLoading ? (
        <div className="grid min-h-[30vh] place-items-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : reg.error || !reg.data ? (
        <Panel><Empty title="Não foi possível carregar os dados do MDM.">
          <p>{(reg.error as Error | null)?.message}</p><Button className="mt-3" onClick={() => reg.refetch()}>Tentar novamente</Button>
        </Empty></Panel>
      ) : section === "telefones" ? (
        <PhonesTab storeId={storeId} reg={reg.data} next={next} canEdit={canEdit} extra={restrictions} onNew={() => setRegister(true)} onOpen={setPhone} onOpenClient={setClient} />
      ) : section === "clientes" ? (
        <div className="space-y-4">
          <ClientsTab storeId={storeId} canEdit={canEdit} onNew={() => setRegister(true)} onOpenPhone={setPhone} />
          <GuarantorsList storeId={storeId} onOpenClient={setClient} />
        </div>
      ) : section === "contratos" ? (
        <ContractsSection storeId={storeId} reg={reg.data} canEdit={canEdit} onOpenClient={setClient} onOpenPhone={setPhone} onNew={addButton} />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <h1 className="font-display text-2xl font-semibold">Visão geral</h1>
              <p className="text-sm text-muted-foreground">Acompanhe os telefones e os recebimentos da sua loja</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {canEdit && <Button className="bg-gold text-gold-foreground hover:bg-gold/90" onClick={() => setRegister(true)}><UserPlus className="h-4 w-4" />Cadastrar cliente</Button>}
              <Button variant="outline" asChild><Link to="/app/vendas/nova"><ShoppingCart className="h-4 w-4" />Nova venda</Link></Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-56 flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="h-9 pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por cliente, CPF, IMEI ou modelo" aria-label="Buscar telefones" />
            </div>
            <Filters period={period} setPeriod={setPeriod} modality={modality} setModality={setModality} />
          </div>
          <MoneyCards fin={fin.data} loading={fin.isLoading} error={fin.error} period={period} />
          <PhonesTab storeId={storeId} reg={reg.data} next={next} canEdit={canEdit} extra={restrictions} onNew={() => setRegister(true)} onOpen={setPhone} onOpenClient={setClient} search={q} filters={false} />
          {sub ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <SubscriptionCard sub={sub} payments={payments} canConclude={canConclude} termsOk={termsReady(data.settings)} onConclude={() => setConclude(true)} onBills={() => go("mensalidade")} />
              <CapacityCard sub={sub} use={use} canManage={perms.manageTeam} />
            </div>
          ) : (
            <NinjaOnePanel storeId={storeId} />
          )}
          {!sub && (
            <div className="grid gap-4 lg:grid-cols-2">
              <CourtesyNotice />
              <TechnicalSettings storeId={storeId} access={data.access} />
            </div>
          )}
        </div>
      )}

      <div className="pt-2">
        <Link to="/app" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3.5 w-3.5" />Voltar ao início do Gestão MLI</Link>
      </div>

      {register && reg.data && <RegistrationDialog storeId={storeId} phones={freePhones} onClose={() => setRegister(false)} />}
      {conclude && sub && data.settings && <ConcludeDialog sub={sub} settings={data.settings} online={!!server?.checkout && !!sub.term_months} onClose={() => setConclude(false)} />}
      {phone && <PhoneDetailDialog phoneId={phone} storeId={storeId} canEdit={canEdit} canRemote={perms.mdmRemote} subActive={active}
        onClose={() => setPhone(null)} onOpenClient={(id) => { setPhone(null); setClient(id); }} />}
      {client && <ClientProfileDialog clientId={client} storeId={storeId} canEdit={canEdit} onClose={() => setClient(null)} onOpenPhone={(id) => { setClient(null); setPhone(id); }} />}
    </div>
  );
}

function StateBadge({ sub }: { sub: MdmSubscription }) {
  return (
    <Badge variant="outline" className={cn("ml-1 font-normal", sub.status === "ativa" ? "border-emerald-500/50 text-emerald-600 dark:text-emerald-400" : "border-gold/60 text-gold")}>
      {sub.status === "ativa" ? "MDM ativo" : STATUS_LABEL[sub.status]}
    </Badge>
  );
}

/** Pacote que se paga na página do Asaas (contratado com o pagamento online ligado). */
const payOnline = (s: MdmSubscription) => s.status === "aguardando_pagamento" && s.payment_mode === "provedor" && !!s.term_months;

/** Só abre a conclusão com os termos publicados: sem eles não há o que aceitar nem como pagar. */
export function ConcludeButton({ termsOk, onClick }: { termsOk: boolean; onClick: () => void }) {
  return <Button size="sm" className="bg-gold text-gold-foreground hover:bg-gold/90" disabled={!termsOk} onClick={onClick} title={termsOk ? undefined : "Os termos do serviço ainda não foram publicados"}>Concluir contratação</Button>;
}

function StatusBanner({ sub, canConclude, canManage, termsOk, onConclude, onBills }: { sub: MdmSubscription; canConclude: boolean; canManage: boolean; termsOk: boolean; onConclude: () => void; onBills: () => void }) {
  const expiry = expiryNotice(sub, todayISO());
  // Pacote pago online: a configuração roda sozinha no servidor; o quadro acompanha e deixa repetir.
  if (sub.status === "aguardando_ativacao" && sub.payment_mode === "provedor" && sub.payment_status === "pago") return <SetupBox sub={sub} canManage={canManage} />;
  if (sub.payment_status === "estornado" || (sub.status === "ativa" && expiry))
    return (
      <div className="flex gap-3 rounded-lg border border-gold/40 bg-gold-soft/20 p-4 text-sm">
        <Clock className="mt-0.5 h-4 w-4 shrink-0 text-gold" />
        <p>{sub.payment_status === "estornado" ? "O pagamento do MDM foi estornado. Fale com a equipe para regularizar. Seus dados continuam guardados e nenhum aparelho é bloqueado por isso." : expiry}</p>
      </div>
    );
  if (sub.status === "ativa") return null;
  const map: Partial<Record<MdmSubscription["status"], { title: string; action?: ReactNode }>> = {
    iniciada: {
      title: "Contratação pendente",
      action: canConclude ? (
        <ConcludeButton termsOk={termsOk} onClick={onConclude} />
      ) : undefined,
    },
    solicitada: { title: "Pagamento pendente", action: <Button size="sm" variant="outline" onClick={onBills}>Ver fatura</Button> },
    aguardando_pagamento: { title: "Pagamento pendente", action: <Button size="sm" variant="outline" onClick={onBills}>{payOnline(sub) ? "Pagar" : "Ver fatura"}</Button> },
    aguardando_ativacao: { title: "Pagamento confirmado — configuração do MDM em andamento" },
    cancelamento_solicitado: { title: "Cancelamento solicitado" },
  };
  const m = map[sub.status] ?? { title: STATUS_LABEL[sub.status] };
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-gold/40 bg-gold-soft/20 p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
      <div className="flex gap-3">
        {sub.status === "aguardando_ativacao" ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-gold" /> : <Clock className="mt-0.5 h-4 w-4 shrink-0 text-gold" />}
        <div>
          <p className="font-medium">{m.title}</p>
          <p className="text-muted-foreground">
            {nextStepText(sub)}
            {sub.status === "iniciada" && !termsOk ? " Os termos do serviço ainda não foram publicados pela equipe." : ""}
            {sub.status === "aguardando_ativacao" ? " Você já pode cadastrar clientes e iPhones; a inscrição dos telefones no MDM abre quando o serviço estiver ativo." : sub.status !== "cancelamento_solicitado" ? " A dashboard abre assim que o pagamento for confirmado." : ""}
          </p>
        </div>
      </div>
      {m.action && <div className="shrink-0">{m.action}</div>}
    </div>
  );
}

function Filters({ period, setPeriod, modality, setModality }: {
  period?: PeriodKey; setPeriod?: (p: PeriodKey) => void; modality: ModalityFilter; setModality: (m: ModalityFilter) => void;
}) {
  const sel = "h-9 rounded-md border bg-background px-3 text-sm";
  return (
    <div className="flex flex-wrap gap-2">
      {period && setPeriod && (
        <select className={sel} value={period} onChange={(e) => setPeriod(e.target.value as PeriodKey)} aria-label="Período">
          {(Object.keys(PERIOD_LABEL) as PeriodKey[]).map((k) => <option key={k} value={k}>{PERIOD_LABEL[k]}</option>)}
        </select>
      )}
      <select className={sel} value={modality} onChange={(e) => setModality(e.target.value as ModalityFilter)} aria-label="Modalidade">
        {(Object.keys(MODALITY_FILTER_LABEL) as ModalityFilter[]).map((k) => <option key={k} value={k}>{MODALITY_FILTER_LABEL[k]}</option>)}
      </select>
    </div>
  );
}

/** Quatro valores de naturezas diferentes, nunca somados entre si. Vendas/locações dos clientes, não a mensalidade do MDM. */
function MoneyCards({ fin, loading, error, period }: { fin: MdmFinance | undefined; loading: boolean; error: unknown; period: PeriodKey }) {
  const p = PERIOD_LABEL[period].toLowerCase();
  const cards: Array<{ label: string; key: "received" | "receivable" | "overdue" | "sold"; tip: string; tone?: "bad" }> = [
    { label: "Recebido no período", key: "received", tip: `Pagamentos confirmados (${p}) das vendas ligadas aos telefones do MDM: entradas e parcelas, já com pagamentos parciais. Estornos saem do valor e devoluções são descontadas.` },
    { label: "A receber", key: "receivable", tip: "Saldo das parcelas em aberto que ainda não venceram (de hoje em diante). Parcela paga em parte conta só o que falta." },
    { label: "Em atraso", key: "overdue", tip: "Saldo das parcelas vencidas e não pagas. Não gera bloqueio nem comando nos aparelhos.", tone: "bad" },
    { label: "Total vendido", key: "sold", tip: `Valor das vendas concluídas (${p}) ligadas a telefones do MDM. Vendas canceladas ficam fora. Locações ainda não têm cobrança no Gestão e não entram.` },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {cards.map((c) => {
        const v = fin?.allowed ? fin[c.key] : null;
        const n = v != null ? Number(v) : 0;
        return (
          <div key={c.key} className="rounded-lg border bg-card p-4">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">{c.label}<InfoTip label={c.label}>{c.tip}</InfoTip></div>
            <p className={cn("mt-2 font-display text-xl font-semibold tabular-nums sm:text-2xl", c.tone === "bad" && n > 0 && "text-destructive")}>
              {loading ? <span className="text-muted-foreground">…</span> : error ? "—" : fin && !fin.allowed ? <span className="text-sm font-normal text-muted-foreground">Sem permissão</span> : formatBRL(v ?? 0)}
            </p>
          </div>
        );
      })}
      {error ? <p className="col-span-full text-xs text-destructive">Não foi possível carregar os valores: {(error as Error).message}</p> : null}
    </div>
  );
}

function SubscriptionCard({ sub, payments, canConclude, termsOk, onConclude, onBills }: {
  sub: MdmSubscription; payments: MdmPayment[]; canConclude: boolean; termsOk: boolean; onConclude: () => void; onBills: () => void;
}) {
  const bill = billingSummary(payments, todayISO());
  const next = bill.nextDue ?? sub.next_charge_date;
  const status = sub.status === "iniciada" ? "Contratação não concluída" : bill.overdueCents > 0 ? "Fatura vencida" : bill.openCents > 0 ? "Fatura em aberto" : PAYMENT_LABEL[sub.payment_status];
  return (
    <Panel title="Assinatura MDM" action={
      sub.status === "iniciada"
        ? canConclude ? <ConcludeButton termsOk={termsOk} onClick={onConclude} /> : undefined
        : <Button size="sm" variant="outline" onClick={onBills}>Ver fatura</Button>
    }>
      <dl className="grid grid-cols-2 gap-4 p-4 text-sm">
        <div><dt className="text-xs text-muted-foreground">{sub.term_months ? "Valor contratado" : "Mensalidade"}</dt><dd className="mt-0.5 font-medium tabular-nums">{priceLabel(sub.monthly_price, sub.term_months)}</dd></div>
        <div><dt className="text-xs text-muted-foreground">{bill.nextDue || !sub.term_months ? "Próximo vencimento" : "Certificados válidos até"}</dt><dd className="mt-0.5 font-medium">{next ? day(next) : "Ainda não informado"}</dd></div>
        <div className="col-span-2"><dt className="text-xs text-muted-foreground">Cobrança</dt>
          <dd className={cn("mt-0.5 font-medium", bill.overdueCents > 0 && "text-destructive")}>{status}{bill.openCents > 0 ? ` · ${formatCents(bill.openCents)}` : ""}</dd></div>
      </dl>
      <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">Valor que a loja paga pelo MDM. Não se mistura com as parcelas dos clientes.</p>
    </Panel>
  );
}

function CapacityCard({ sub, use, canManage }: { sub: MdmSubscription; use: ReturnType<typeof slots>; canManage: boolean }) {
  return (
    <Panel title="Capacidade do plano" action={canManage ? <Button size="sm" variant="outline" asChild><Link to="/app/mdm/planos">Aumentar plano</Link></Button> : undefined}>
      <div className="space-y-3 p-4 text-sm">
        <dl className="grid grid-cols-3 gap-2">
          <div><dt className="text-xs text-muted-foreground">Limite</dt><dd className="font-medium tabular-nums">{sub.device_limit}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Em uso</dt><dd className="font-medium tabular-nums">{use.used}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Livres</dt><dd className={cn("font-medium tabular-nums", use.over && "text-destructive")}>{use.free}</dd></div>
        </dl>
        <Progress value={use.pct} aria-label="Uso da capacidade" className="h-1.5" />
        {use.over && <p className="flex gap-1.5 text-xs text-destructive"><AlertTriangle className="h-3.5 w-3.5" />Acima do limite contratado.</p>}
        <p className="text-xs text-muted-foreground">Ocupam vaga: telefones gerenciados e inscrições pendentes. Cadastro local não ocupa.</p>
      </div>
    </Panel>
  );
}

const PAY_STATUS: Record<MdmPayment["status"], string> = { pendente: "Em aberto", pago: "Pago", falhou: "Não aprovado", estornado: "Estornado", cancelado: "Cancelada" };

/** Faturas do MDM (o que a loja paga pelo serviço). Só dados lançados pelo provedor ou pela equipe. */
function Mensalidade({ sub, payments, checkout, canManage, returned, canConclude, termsOk, onConclude }: { sub: MdmSubscription; payments: MdmPayment[]; checkout: boolean; canManage: boolean; returned: boolean; canConclude: boolean; termsOk: boolean; onConclude: () => void }) {
  const today = todayISO();
  const bill = billingSummary(payments, today);
  const next = bill.nextDue ?? sub.next_charge_date;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          [sub.term_months ? "Valor contratado" : "Mensalidade contratada", priceLabel(sub.monthly_price, sub.term_months)],
          ["Valor em aberto", formatCents(bill.openCents) + (bill.overdueCents ? ` (${formatCents(bill.overdueCents)} vencido)` : "")],
          ["Total pago", formatCents(bill.paidCents)],
          [bill.nextDue || !sub.term_months ? "Próximo vencimento" : "Certificados válidos até", next ? day(next) : "—"],
        ].map(([l, v]) => (
          <div key={l} className="rounded-lg border bg-card p-4"><p className="text-xs text-muted-foreground">{l}</p><p className="mt-1 font-display text-lg font-semibold tabular-nums">{v}</p></div>
        ))}
      </div>
      {sub.status === "iniciada" && (
        <div className="flex flex-col gap-2 rounded-lg border border-gold/40 p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
          <span>A contratação ainda não foi concluída. Nenhuma fatura é emitida antes disso.</span>
          {canConclude && <ConcludeButton termsOk={termsOk} onClick={onConclude} />}
        </div>
      )}
      {payOnline(sub) && <PayBox sub={sub} canManage={canManage} returned={returned} />}
      {!checkout && !payOnline(sub) && sub.status !== "iniciada" && (
        <p className="rounded-lg border p-3 text-xs text-muted-foreground">Pagamento online ainda não disponível. A equipe MLI envia os dados de pagamento e confirma aqui quando o valor for recebido; voltar de uma página de pagamento nunca confirma pagamento.</p>
      )}
      <Panel title="Faturas do MDM">
        {payments.length === 0 ? <Empty title="Nenhuma fatura lançada ainda." /> : (
          <ul className="divide-y text-sm">
            {payments.map((p) => {
              const overdue = p.status === "pendente" && p.due_date && p.due_date < today;
              return (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <div>
                    <p className="font-medium tabular-nums">{p.amount != null ? formatBRL(p.amount) : "—"}</p>
                    <p className="text-xs text-muted-foreground">{p.due_date ? `Vencimento ${day(p.due_date)}` : `Lançada em ${day(p.created_at)}`}{p.paid_at ? ` · pago em ${day(p.paid_at)}` : ""}{p.period_end ? ` · referente até ${day(p.period_end)}` : ""}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {safeHref(p.receipt_url) && <a href={safeHref(p.receipt_url)} target="_blank" rel="noreferrer" className="text-xs text-gold hover:underline">Comprovante</a>}
                    <Badge variant="outline" className={cn(p.status === "pago" && "border-emerald-500/50 text-emerald-600 dark:text-emerald-400", (overdue || p.status === "falhou") && "border-destructive/60 text-destructive", p.status === "pendente" && !overdue && "border-gold/60 text-gold")}>
                      {overdue ? "Vencida" : PAY_STATUS[p.status]}
                    </Badge>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </div>
  );
}
