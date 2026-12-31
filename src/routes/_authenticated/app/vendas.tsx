import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Cake, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Columns3, Download, FilePlus2, FileText, Plus, Search, ShoppingCart, SlidersHorizontal, Upload, Wrench, X } from "lucide-react";
import type { DateRange } from "react-day-picker";
import { ptBR } from "date-fns/locale";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { PAYMENT_LABEL, SALE_STATUS_LABEL, type Sale } from "@/lib/sales";
import { formatCents, toCents } from "@/lib/money";
import { showGestaoSale } from "@/lib/sales-list";
import { formatDate, formatDateTime, todayISO, TZ } from "@/lib/format";
import { usedOptions } from "@/lib/sale-form";
import { useBirthdays } from "@/hooks/use-birthdays";
import { NO_PERIOD, pageWindow, periodLabel, presetPeriod, samePeriod, shiftPeriod, type Period } from "@/lib/sale-period";
import { ALL, EMPTY_FILTERS, EXPORT_HEADER, exportRows, filterSales, importedPayments, salesPdf, toCsv, toXml, type SaleFilters, type SaleListRow } from "@/lib/sale-actions";
import { SaleActionsMenu } from "@/components/app/SaleActions";
import { CreateReceipt } from "@/components/app/CustomReceipt";
import { SaleHistoryImport } from "@/components/app/SaleHistoryImport";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export const Route = createFileRoute("/_authenticated/app/vendas")({
  head: () => ({ meta: [{ title: "Vendas — MLI Gestão" }, { name: "description", content: "Vendas, trocas, pagamentos combinados e recibos." }, { property: "og:title", content: "Vendas — MLI Gestão" }, { property: "og:description", content: "Vendas, trocas, pagamentos combinados e recibos." }] }),
  component: Vendas,
});

type SaleRow = Sale & {
  clients: { name: string; document: string | null } | null;
  sale_payments: Array<{ method: keyof typeof PAYMENT_LABEL }>;
  sale_items: Array<{ devices: { imei1: string | null; imei2: string | null } | null }>;
};
const PAGE = 20;
const COLUMNS = [["code", "Cód."], ["client", "Cliente"], ["seller", "Vendedor"], ["when", "Data da venda"], ["type", "Tipo de venda"], ["total", "Valor (R$)"], ["status", "Status"]] as const;
type Column = (typeof COLUMNS)[number][0];
const COLUMNS_KEY = "mli-vendas-colunas-ocultas";
const readHidden = (): Column[] => {
  try { const v: unknown = JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? "[]"); return Array.isArray(v) ? COLUMNS.map((c) => c[0]).filter((c) => v.includes(c)) : []; } catch { return []; }
};
const onlyDigits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
const EXTRA = ["seller", "type", "payment", "model", "client", "document", "code", "value", "note", "imei", "origin"] as const;
/** Data curta como no Mercado Phone; o ano só aparece quando não é o atual. */
const shortDate = (day: string) => { const [y, m, d] = day.split("-"); return y === todayISO().slice(0, 4) ? `${d}/${m}` : `${d}/${m}/${y}`; };
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });

function Vendas() {
  const { store, perms } = useStore();
  const birthdaysToday = (useBirthdays(store.id).data ?? []).filter((r) => r.days === 0 && !r.greeted).length;
  const [f, setF] = useState<SaleFilters>(EMPTY_FILTERS);
  const [draft, setDraft] = useState<SaleFilters>(EMPTY_FILTERS);
  const [more, setMore] = useState(false);
  const [page, setPage] = useState(1);
  const [calendar, setCalendar] = useState(false);
  const [range, setRange] = useState<DateRange | undefined>();
  const [hidden, setHidden] = useState<Column[]>(readHidden);
  const [tool, setTool] = useState<"recibo" | "importar" | null>(null);
  const set = (p: Partial<SaleFilters>) => { setF((x) => ({ ...x, ...p })); setPage(1); };
  const edit = (p: Partial<SaleFilters>) => setDraft((x) => ({ ...x, ...p }));

  const { data, isLoading, error } = useQuery({
    queryKey: ["sales", store.id],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sales")
        .select("*, clients(name, document), sale_payments(method), sale_items(devices(imei1, imei2))")
        .eq("store_id", store.id)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as SaleRow[];
    },
  });
  const history = useQuery({
    queryKey: ["historical-sales", store.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("historical_sales")
        .select("id, sold_on, client_name, total, seller_name, lead_source, source_sale_id, payment_method, clients(name, document), historical_sale_items(imei)")
        .eq("store_id", store.id)
        .order("sold_on", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });
  // Vendas do Mercado Phone que entraram como venda do PDV (caminho antigo): liga a venda ao número de origem.
  const mpImports = useQuery({
    queryKey: ["mercado-phone-imports", store.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("mercado_phone_imports")
        .select("sale_id, remote_id")
        .eq("store_id", store.id)
        .not("sale_id", "is", null);
      if (error) throw error;
      return data ?? [];
    },
  });

  const cancelled = useQuery({
    queryKey: ["historical-sales-cancelled", store.id],
    queryFn: async () => {
      const { data, error } = await supabase.from("historical_sales_cancelled").select("id, sold_on, client_name, total, seller_name, lead_source, source_sale_id, items").eq("store_id", store.id);
      if (error) throw error;
      return data ?? [];
    },
  });
  const members = useQuery({
    queryKey: ["sale-list-sellers", store.id],
    queryFn: async () => {
      const { data, error } = await supabase.from("store_members").select("user_id, email, mp_seller_name").eq("store_id", store.id);
      if (error) throw error;
      return new Map((data ?? []).map((m) => [m.user_id as string, m.mp_seller_name || m.email || "Sem nome"]));
    },
  });

  const rows = useMemo((): SaleListRow[] => {
    const remoteBySale = new Map((mpImports.data ?? []).map((m) => [m.sale_id as string, String(m.remote_id)]));
    const historySourceIds = new Set((history.data ?? []).flatMap((h) => (h.source_sale_id ? [h.source_sale_id] : [])));
    const gestao = (data ?? []).map((s) => ({ at: new Date(s.created_at).getTime(), row: {
      kind: "gestao" as const, id: s.id, code: String(s.receipt_number ?? "—"), client: s.clients?.name ?? "Cliente não identificado", seller: members.data?.get(s.seller_id ?? "") ?? "—",
      day: dayOf(s.created_at), when: formatDateTime(s.created_at), type: s.sale_type ?? "", totalCents: toCents(s.total), balanceCents: s.status === "concluida" ? toCents(s.balance) : 0, status: s.status,
      document: onlyDigits(s.clients?.document), imeis: s.sale_items.flatMap((i) => [i.devices?.imei1, i.devices?.imei2]).map(onlyDigits).filter(Boolean),
      payments: [...new Set(s.sale_payments.map((p) => PAYMENT_LABEL[p.method]))], model: Number(s.trade_in_value) > 0 ? ("upgrade" as const) : ("normal" as const), note: s.internal_note ?? "",
      replaced: !showGestaoSale(s, ALL, remoteBySale, historySourceIds),
    } }));
    type Imported = { id: string; sold_on: string; client_name: string; total: number; seller_name: string | null; lead_source: string | null; source_sale_id: string | null };
    const imported = (h: Imported, name: string, off: boolean, extra: Pick<SaleListRow, "document" | "imeis" | "payments" | "model">) => ({
      // Data de ordenação comum: histórico pelo meio-dia do dia da venda.
      at: new Date(`${h.sold_on}T12:00:00-03:00`).getTime(), row: { kind: off ? ("mercado_phone_cancelada" as const) : ("mercado_phone" as const), id: h.id, code: h.source_sale_id ?? "—", client: name, seller: h.seller_name ?? "—",
        day: h.sold_on, when: formatDate(h.sold_on), type: h.lead_source ?? "", totalCents: toCents(h.total), balanceCents: 0, status: off ? ("cancelada" as const) : ("concluida" as const), note: "", replaced: false, ...extra } });
    const itemImeis = (items: unknown) => (Array.isArray(items) ? items : []).map((i: { imei?: string | null } | null) => onlyDigits(i?.imei)).filter(Boolean);
    return [...gestao, ...(history.data ?? []).map((h) => imported(h, h.clients?.name ?? h.client_name, false, { document: onlyDigits(h.clients?.document), imeis: itemImeis(h.historical_sale_items), ...importedPayments(h.payment_method) })), ...(cancelled.data ?? []).map((h) => imported(h, h.client_name, true, { document: "", imeis: itemImeis(h.items), payments: [], model: "normal" }))]
      .sort((a, b) => b.at - a.at || b.row.code.localeCompare(a.row.code, "pt-BR", { numeric: true })).map((x) => x.row);
  }, [data, history.data, cancelled.data, mpImports.data, members.data]);
  const filtered = useMemo(() => filterSales(rows, f), [rows, f]);
  const count = (status: string) => filterSales(rows, { ...f, status }).length;
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const current = Math.min(page, pages);
  const shown = filtered.slice((current - 1) * PAGE, current * PAGE);
  const sellers = usedOptions(rows.map((r) => (r.seller === "—" ? "" : r.seller)), []);
  const types = usedOptions(rows.map((r) => r.type), []);
  const payments = usedOptions(rows.flatMap((r) => r.payments), []);
  const sum = filtered.reduce((a, r) => a + (r.status === "concluida" ? r.totalCents : 0), 0);
  const period: Period = { from: f.from, to: f.to };
  const today = todayISO();
  const extraOn = EXTRA.filter((k) => f[k] !== EMPTY_FILTERS[k]).length;
  const show = (c: Column) => !hidden.includes(c);
  function toggleColumn(c: Column) {
    const next = hidden.includes(c) ? hidden.filter((x) => x !== c) : [...hidden, c];
    if (next.length === COLUMNS.length) return;
    setHidden(next);
    try { localStorage.setItem(COLUMNS_KEY, JSON.stringify(next)); } catch { /* sem armazenamento: vale só nesta visita */ }
  }
  function apply(e: FormEvent) { e.preventDefault(); set(Object.fromEntries(EXTRA.map((k) => [k, draft[k]]))); }
  function clearAll() { set(EMPTY_FILTERS); setDraft(EMPTY_FILTERS); }
  const asDate = (day: string) => new Date(`${day}T12:00:00`);
  const asDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  function pickRange(_: DateRange | undefined, day: Date) {
    if (!range?.from || range.to) { setRange({ from: day, to: undefined }); return; }
    const [a, b] = [asDay(range.from), asDay(day)].sort();
    set({ from: a!, to: b! });
    setCalendar(false);
  }

  async function exportFile(kind: "csv" | "pdf" | "xlsx" | "xml") {
    try {
      const name = `vendas-${dayOf(new Date().toISOString())}`;
      let blob: Blob;
      if (kind === "csv") blob = new Blob([toCsv(filtered)], { type: "text/csv;charset=utf-8" });
      else if (kind === "xml") blob = new Blob([toXml(filtered)], { type: "application/xml;charset=utf-8" });
      else if (kind === "pdf") blob = (await salesPdf(filtered, `Vendas · ${store.name} · ${periodLabel(period)}`)).output("blob");
      else {
        const XLSX = await import("xlsx");
        const book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([EXPORT_HEADER, ...exportRows(filtered)]), "Vendas");
        blob = new Blob([XLSX.write(book, { bookType: "xlsx", type: "array" }) as ArrayBuffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      }
      const url = URL.createObjectURL(blob), a = document.createElement("a");
      a.href = url; a.download = `${name}.${kind}`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch { toast.error("Não foi possível exportar."); }
  }

  const pick = (id: string, value: string, onChange: (v: string) => void, options: Array<[string, string]>) => (
    <Select value={value} onValueChange={onChange}><SelectTrigger id={id}><SelectValue /></SelectTrigger><SelectContent><SelectItem value={ALL}>Todos</SelectItem>{options.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent></Select>
  );
  const field = (id: string, label: string, control: ReactNode) => <div className="space-y-1.5"><Label htmlFor={id} className="text-xs">{label}</Label>{control}</div>;
  const text = (key: "client" | "document" | "code" | "value" | "note" | "imei", label: string, mode?: "numeric" | "decimal") =>
    field(`filtro-${key}`, label, <Input id={`filtro-${key}`} {...(mode ? { inputMode: mode } : {})} value={draft[key]} onChange={(e) => edit({ [key]: e.target.value })} />);
  const statusBadge = (r: SaleListRow) => <><Badge variant="secondary" className={cn("rounded-full", r.status === "cancelada" ? "bg-destructive/10 text-destructive" : "bg-success/15 text-success")}>{SALE_STATUS_LABEL[r.status]}</Badge>{r.balanceCents > 0 && <Badge variant="secondary" className="rounded-full bg-warning/20 text-warning-foreground">Saldo {formatCents(r.balanceCents)}</Badge>}</>;
  const clientLink = (r: SaleListRow) => r.kind === "mercado_phone_cancelada" ? <span className="font-medium">{r.client}</span>
    : r.kind === "gestao" ? <Link to="/app/vendas/$id" params={{ id: r.id }} className="font-medium underline-offset-2 hover:underline">{r.client}</Link>
    : <Link to="/app/vendas/historico/$id" params={{ id: r.id }} className="font-medium underline-offset-2 hover:underline">{r.client}</Link>;
  const originName = (r: SaleListRow) => (r.kind === "gestao" ? "Gestão MLI" : "Mercado Phone");
  const loading = isLoading || history.isLoading || cancelled.isLoading;
  const pill = "h-9 rounded-full";
  const tabs: Array<[string, string]> = [[ALL, "Todas"], ["concluida", "Concluídas"], ["cancelada", "Canceladas"]];

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Vendas</h1>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" className="rounded-full"><Link to="/app/vendas/aniversarios"><Cake className="mr-1 h-4 w-4" />Aniversários{birthdaysToday > 0 && <Badge className="ml-2" aria-label={`${birthdaysToday} hoje sem parabéns`}>{birthdaysToday}</Badge>}</Link></Button>
          {perms.registerSales && <Button asChild className="rounded-full"><Link to="/app/vendas/nova" search={{ device: undefined }}><Plus className="mr-1 h-4 w-4" />Nova venda</Link></Button>}
        </div>
      </div>

      <div className="mb-3 rounded-xl border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label="Buscar venda" placeholder="Cliente, código, CPF ou IMEI" className="h-9 rounded-full pl-9" value={f.search} onChange={(e) => set({ search: e.target.value })} />
          </div>
          <div className="flex h-9 w-full items-center rounded-full border sm:w-72">
            <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" aria-label="Período anterior" disabled={!f.from} onClick={() => set(shiftPeriod(period, -1))}><ChevronLeft className="h-4 w-4" /></Button>
            <Popover open={calendar} onOpenChange={(v) => { setCalendar(v); if (v) setRange(f.from ? { from: asDate(f.from), to: asDate(f.to) } : undefined); }}>
              <PopoverTrigger asChild><button type="button" aria-label={`Escolher o período: ${periodLabel(period)}`} className={cn("flex h-full min-w-0 flex-1 items-center justify-center gap-2 rounded text-sm", !f.from && "text-muted-foreground")}><span className="truncate">{periodLabel(period)}</span><CalendarDays className="h-4 w-4 shrink-0" /></button></PopoverTrigger>
              <PopoverContent className="w-auto p-0">
                <Calendar mode="range" locale={ptBR} selected={range} defaultMonth={range?.from ?? asDate(today)} onSelect={pickRange} />
                <p className="px-3 pb-3 text-center text-xs text-muted-foreground">{range?.from && !range.to ? "Escolha o último dia" : "Escolha o primeiro dia"}</p>
              </PopoverContent>
            </Popover>
            <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" aria-label="Próximo período" disabled={!f.from} onClick={() => set(shiftPeriod(period, 1))}><ChevronRight className="h-4 w-4" /></Button>
          </div>
          {([["hoje", "Hoje"], ["semana", "Esta semana"], ["mes", "Este mês"]] as const).map(([k, l]) => {
            const p = presetPeriod(k, today), on = samePeriod(period, p);
            return <Button key={k} size="sm" variant={on ? "default" : "secondary"} aria-pressed={on} className={pill} onClick={() => set(on ? NO_PERIOD : p)}>{l}</Button>;
          })}
          <div role="group" aria-label="Status" className="flex max-w-full overflow-x-auto rounded-full bg-muted p-0.5">
            {tabs.map(([k, l]) => <button key={k} type="button" aria-pressed={f.status === k} onClick={() => set({ status: k })} className={cn("whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium", f.status === k ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>{l} <span className="text-xs opacity-70">{loading ? "…" : count(k)}</span></button>)}
          </div>
          <Button variant="outline" size="sm" className={pill} aria-expanded={more} onClick={() => { setDraft(f); setMore(!more); }}><SlidersHorizontal className="mr-1 h-4 w-4" />Mais filtros{extraOn > 0 && ` (${extraOn})`}</Button>
          <Button variant="outline" size="sm" className={pill} onClick={clearAll}><X className="mr-1 h-4 w-4" />Limpar</Button>
        </div>
        {more && (
          <form onSubmit={apply} className="mt-3 border-t pt-3">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {field("filtro-vendedor", "Vendedor", pick("filtro-vendedor", draft.seller, (seller) => edit({ seller }), sellers.map((x) => [x, x])))}
              {field("filtro-tipo", "Tipo de venda", pick("filtro-tipo", draft.type, (type) => edit({ type }), types.map((x) => [x, x])))}
              {field("filtro-pagamento", "Forma de pagamento", pick("filtro-pagamento", draft.payment, (payment) => edit({ payment }), payments.map((x) => [x, x])))}
              {field("filtro-modelo", "Modelo da venda", pick("filtro-modelo", draft.model, (model) => edit({ model }), [["normal", "Venda normal"], ["upgrade", "Venda com upgrade"]]))}
              {text("client", "Cliente")}
              {text("document", "CPF do cliente", "numeric")}
              {text("code", "Cód.", "numeric")}
              {text("value", "Valor (igual a)", "decimal")}
              {text("note", "Observação interna")}
              {text("imei", "IMEI (inteiro ou parte)", "numeric")}
              {field("filtro-origem", "Origem", pick("filtro-origem", draft.origin, (origin) => edit({ origin }), [["gestao", "Gestão MLI"], ["mercado_phone", "Mercado Phone"]]))}
            </div>
            <div className="mt-3 flex justify-end gap-2"><Button type="button" variant="outline" size="sm" className={pill} onClick={() => setMore(false)}>Fechar</Button><Button type="submit" size="sm" className={pill}>Aplicar</Button></div>
          </form>
        )}
      </div>

      <div className="rounded-xl border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 p-3">
          <div><h2 className="font-semibold">Lista de vendas</h2><p className="text-xs text-muted-foreground">{formatCents(sum)} em vendas concluídas</p></div>
          <div className="flex flex-wrap gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className={cn(pill, "hidden lg:inline-flex")}><Columns3 className="mr-1 h-4 w-4" />Colunas<ChevronDown className="ml-1 h-3 w-3" /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">{COLUMNS.map(([k, l]) => <DropdownMenuCheckboxItem key={k} checked={show(k)} onSelect={(e) => e.preventDefault()} onCheckedChange={() => toggleColumn(k)}>{l}</DropdownMenuCheckboxItem>)}</DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className={pill} disabled={!filtered.length}><Download className="mr-1 h-4 w-4" />Exportar<ChevronDown className="ml-1 h-3 w-3" /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => void exportFile("csv")}>CSV</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void exportFile("pdf")}>PDF</DropdownMenuItem>
                <DropdownMenuLabel className="text-xs text-muted-foreground">Mais formatos</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => void exportFile("xlsx")}>Excel (XLSX)</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void exportFile("xml")}>XML</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className={pill}><Wrench className="mr-1 h-4 w-4" />Ferramentas<ChevronDown className="ml-1 h-3 w-3" /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {perms.viewContracts && <DropdownMenuItem onSelect={() => setTool("recibo")}><FilePlus2 />Criar recibo</DropdownMenuItem>}
                <DropdownMenuItem asChild><Link to="/app/avaliacao"><SlidersHorizontal />Avaliar usado / simular troca</Link></DropdownMenuItem>
                {perms.manageTeam && <>
                  <DropdownMenuItem onSelect={() => setTool("importar")}><Upload />Importar vendas</DropdownMenuItem>
                  <DropdownMenuItem asChild><Link to="/app/vendas/importar-pdf"><FileText />Importar vendas por PDF</Link></DropdownMenuItem>
                </>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {loading ? (
          <div className="space-y-2 p-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div>
        ) : error || history.error || cancelled.error ? (
          <p role="alert" className="p-6 text-destructive">Erro ao carregar as vendas.</p>
        ) : filtered.length === 0 ? (
          <div className="border-t p-12 text-center">
            <ShoppingCart className="mx-auto h-8 w-8 text-muted-foreground" />
            <p className="mt-3 font-semibold">{rows.length ? "Nenhuma venda com esses filtros" : "Nenhuma venda registrada"}</p>
            {!rows.length && perms.registerSales && <Button asChild className="mt-4"><Link to="/app/vendas/nova" search={{ device: undefined }}>Registrar a primeira venda</Link></Button>}
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="w-40 px-3 py-2"><span className="sr-only">Ações</span></th>{COLUMNS.filter(([k]) => show(k)).map(([k, l]) => <th key={k} className={cn("whitespace-nowrap px-3 py-2 font-medium", k === "total" && "text-right")}>{l}</th>)}</tr></thead>
                <tbody>{shown.map((r) => (
                  <tr key={`${r.kind}-${r.id}`} className="border-b hover:bg-muted/40">
                    <td className="px-3 py-1.5"><SaleActionsMenu row={r} icons /></td>
                    {show("code") && <td className="whitespace-nowrap px-3 py-1.5" title={`Origem: ${originName(r)}`}>{r.code}</td>}
                    {show("client") && <td className="px-3 py-1.5">{clientLink(r)}</td>}
                    {show("seller") && <td className="max-w-40 truncate px-3 py-1.5" title={r.seller}>{r.seller}</td>}
                    {show("when") && <td className="whitespace-nowrap px-3 py-1.5" title={r.when}>{shortDate(r.day)}{r.kind === "gestao" && ` ${r.when.slice(-5)}`}</td>}
                    {show("type") && <td className="max-w-40 truncate px-3 py-1.5" title={r.type}>{r.type || "—"}</td>}
                    {show("total") && <td className="whitespace-nowrap px-3 py-1.5 text-right font-semibold">{formatCents(r.totalCents).replace(/^R\$\s*/, "")}</td>}
                    {show("status") && <td className="px-3 py-1.5"><div className="flex flex-wrap gap-1">{statusBadge(r)}</div></td>}
                  </tr>))}</tbody>
              </table>
            </div>
            <ul className="divide-y border-t lg:hidden">{shown.map((r) => (
              <li key={`${r.kind}-${r.id}`} className="p-3">
                <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="break-words">{clientLink(r)}</p><p className="text-xs text-muted-foreground">{[r.code, r.when, r.seller, r.type].filter((x) => x && x !== "—").join(" · ")}</p></div><p className="shrink-0 font-display font-semibold">{formatCents(r.totalCents)}</p></div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2"><SaleActionsMenu row={r} icons /><div className="flex flex-wrap gap-1">{statusBadge(r)}</div></div>
              </li>))}</ul>
            <div className="space-y-2 p-3 text-center">
              <p className="text-sm text-muted-foreground">{(current - 1) * PAGE + 1} a {(current - 1) * PAGE + shown.length} de {filtered.length} registros</p>
              {pages > 1 && <nav aria-label="Páginas" className="flex flex-wrap justify-center gap-1">
                <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" aria-label="Página anterior" disabled={current === 1} onClick={() => setPage(current - 1)}><ChevronLeft className="h-4 w-4" /></Button>
                {pageWindow(current, pages).map((n) => <Button key={n} variant={n === current ? "default" : "ghost"} size="icon" className="h-8 w-8 rounded-full" aria-label={`Página ${n}`} {...(n === current ? { "aria-current": "page" as const } : {})} onClick={() => setPage(n)}>{n}</Button>)}
                <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" aria-label="Próxima página" disabled={current === pages} onClick={() => setPage(current + 1)}><ChevronRight className="h-4 w-4" /></Button>
              </nav>}
            </div>
          </>
        )}
      </div>
      <CreateReceipt control={{ open: tool === "recibo", onOpenChange: (v) => setTool(v ? "recibo" : null) }} />
      <SaleHistoryImport open={tool === "importar"} onOpenChange={(v) => setTool(v ? "importar" : null)} />
    </div>
  );
}
