import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ChevronDown, Download, Eraser, FileText, Plus, ShoppingCart } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { SALE_STATUS_LABEL, type Sale } from "@/lib/sales";
import { formatCents, toCents } from "@/lib/money";
import { showGestaoSale } from "@/lib/sales-list";
import { formatDate, formatDateTime, TZ } from "@/lib/format";
import { usedOptions } from "@/lib/sale-form";
import { ALL, EMPTY_FILTERS, EXPORT_HEADER, exportRows, filterSales, toCsv, type SaleFilters, type SaleListRow } from "@/lib/sale-actions";
import { SaleActionsMenu, SaleInvoiceMenu } from "@/components/app/SaleActions";
import { PageHeader } from "@/components/app/PageHeader";
import { CreateReceipt } from "@/components/app/CustomReceipt";
import { SaleHistoryImport } from "@/components/app/SaleHistoryImport";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export const Route = createFileRoute("/_authenticated/app/vendas")({
  head: () => ({ meta: [{ title: "Vendas — MLI Gestão" }, { name: "description", content: "Vendas, trocas, pagamentos combinados e recibos." }, { property: "og:title", content: "Vendas — MLI Gestão" }, { property: "og:description", content: "Vendas, trocas, pagamentos combinados e recibos." }] }),
  component: Vendas,
});

type SaleRow = Sale & { clients: { name: string } | null };
const PAGE = 50;
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });

function Vendas() {
  const { store, perms } = useStore();
  const [f, setF] = useState<SaleFilters>(EMPTY_FILTERS);
  const [limit, setLimit] = useState(PAGE);
  const set = (p: Partial<SaleFilters>) => { setF((x) => ({ ...x, ...p })); setLimit(PAGE); };

  const { data, isLoading, error } = useQuery({
    queryKey: ["sales", store.id],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sales")
        .select("*, clients(name)")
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
        .select("id, sold_on, client_name, total, seller_name, lead_source, source_sale_id, clients(name)")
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
      const { data, error } = await supabase.from("historical_sales_cancelled").select("id, sold_on, client_name, total, seller_name, lead_source, source_sale_id").eq("store_id", store.id);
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
    // Cópia cancelada de venda do Mercado Phone já presente no histórico: só no filtro "Canceladas".
    const gestao = (data ?? []).filter((s) => showGestaoSale(s, f.status, remoteBySale, historySourceIds)).map((s) => ({ at: new Date(s.created_at).getTime(), row: {
      kind: "gestao" as const, id: s.id, code: String(s.receipt_number ?? "—"), client: s.clients?.name ?? "Cliente não identificado", seller: members.data?.get(s.seller_id ?? "") ?? "—",
      day: dayOf(s.created_at), when: formatDateTime(s.created_at), type: s.sale_type ?? "", totalCents: toCents(s.total), balanceCents: s.status === "concluida" ? toCents(s.balance) : 0, status: s.status,
    } }));
    const imported = (h: { id: string; sold_on: string; client_name: string; total: number; seller_name: string | null; lead_source: string | null; source_sale_id: string | null }, name: string, off: boolean) => ({
      // Data de ordenação comum: histórico pelo meio-dia do dia da venda.
      at: new Date(`${h.sold_on}T12:00:00-03:00`).getTime(), row: { kind: off ? ("mercado_phone_cancelada" as const) : ("mercado_phone" as const), id: h.id, code: h.source_sale_id ?? "—", client: name, seller: h.seller_name ?? "—",
        day: h.sold_on, when: formatDate(h.sold_on), type: h.lead_source ?? "", totalCents: toCents(h.total), balanceCents: 0, status: off ? ("cancelada" as const) : ("concluida" as const) } });
    return [...gestao, ...(history.data ?? []).map((h) => imported(h, h.clients?.name ?? h.client_name, false)), ...(cancelled.data ?? []).map((h) => imported(h, h.client_name, true))]
      .sort((a, b) => b.at - a.at || b.row.code.localeCompare(a.row.code, "pt-BR", { numeric: true })).map((x) => x.row);
  }, [data, history.data, cancelled.data, mpImports.data, members.data, f.status]);
  const filtered = useMemo(() => filterSales(rows, f), [rows, f]);
  const shown = filtered.slice(0, limit);
  const sellers = usedOptions(rows.map((r) => (r.seller === "—" ? "" : r.seller)), []);
  const types = usedOptions(rows.map((r) => r.type), []);
  const sum = filtered.reduce((a, r) => a + (r.status === "concluida" ? r.totalCents : 0), 0);

  async function exportFile(kind: "csv" | "xlsx") {
    try {
      const name = `vendas-${dayOf(new Date().toISOString())}`;
      let blob: Blob;
      if (kind === "csv") blob = new Blob([toCsv(filtered)], { type: "text/csv;charset=utf-8" });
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

  const pick = (label: string, value: string, onChange: (v: string) => void, all: string, options: Array<[string, string]>) => (
    <Select value={value} onValueChange={onChange}><SelectTrigger aria-label={label}><SelectValue /></SelectTrigger><SelectContent><SelectItem value={ALL}>{all}</SelectItem>{options.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent></Select>
  );
  const dirty = JSON.stringify(f) !== JSON.stringify(EMPTY_FILTERS);
  const statusBadge = (r: SaleListRow) => <><Badge variant="secondary" className={r.status === "cancelada" ? "bg-destructive/10 text-destructive" : "bg-success/15 text-success"}>{SALE_STATUS_LABEL[r.status]}</Badge>{r.balanceCents > 0 && <Badge variant="secondary" className="bg-warning/20 text-warning-foreground">Saldo {formatCents(r.balanceCents)}</Badge>}</>;
  const clientLink = (r: SaleListRow) => r.kind === "mercado_phone_cancelada" ? <span className="font-medium">{r.client}</span>
    : r.kind === "gestao" ? <Link to="/app/vendas/$id" params={{ id: r.id }} className="font-medium underline-offset-2 hover:underline">{r.client}</Link>
    : <Link to="/app/vendas/historico/$id" params={{ id: r.id }} className="font-medium underline-offset-2 hover:underline">{r.client}</Link>;
  const loading = isLoading || history.isLoading || cancelled.isLoading;

  return (
    <div>
      <PageHeader
        title="Vendas"
        subtitle="Vendas concluídas, trocas e recebimentos."
        actions={<div className="flex flex-wrap gap-2"><CreateReceipt /><SaleHistoryImport />{perms.manageTeam && <Button asChild variant="outline"><Link to="/app/vendas/importar-pdf"><FileText className="mr-1 h-4 w-4" />Importar vendas por PDF</Link></Button>}{perms.registerSales && <Button asChild><Link to="/app/vendas/nova" search={{ device: undefined }}><Plus className="mr-1 h-4 w-4" />Nova venda</Link></Button>}</div>}
      />
      <div className="mb-4 rounded-xl border bg-card p-3">
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-9">
          <Input aria-label="Cód." placeholder="Cód." inputMode="numeric" value={f.code} onChange={(e) => set({ code: e.target.value })} />
          <Input aria-label="Cliente" placeholder="Cliente" value={f.client} onChange={(e) => set({ client: e.target.value })} />
          {pick("Vendedor", f.seller, (seller) => set({ seller }), "Vendedor: todos", sellers.map((x) => [x, x]))}
          <Input aria-label="Data de" type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} />
          <Input aria-label="Data até" type="date" value={f.to} onChange={(e) => set({ to: e.target.value })} />
          {pick("Tipo de venda", f.type, (type) => set({ type }), "Tipo: todos", types.map((x) => [x, x]))}
          <Input aria-label="Valor" placeholder="Valor (R$)" inputMode="decimal" value={f.value} onChange={(e) => set({ value: e.target.value })} />
          {pick("Status", f.status, (status) => set({ status }), "Status: todos", [["concluida", "Concluída"], ["cancelada", "Cancelada"]])}
          {pick("Origem", f.origin, (origin) => set({ origin }), "Origem: todas", [["gestao", "Gestão MLI"], ["mercado_phone", "Mercado Phone"]])}
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm">
          <p className="text-muted-foreground">{filtered.length} venda{filtered.length === 1 ? "" : "s"} · {formatCents(sum)} concluídos</p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={!dirty} onClick={() => set(EMPTY_FILTERS)}><Eraser className="mr-1 h-4 w-4" />Limpar filtros</Button>
            <DropdownMenu><DropdownMenuTrigger asChild><Button variant="outline" size="sm" disabled={!filtered.length}><Download className="mr-1 h-4 w-4" />Exportar<ChevronDown className="ml-1 h-3 w-3" /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem onSelect={() => void exportFile("xlsx")}>Excel (XLSX)</DropdownMenuItem><DropdownMenuItem onSelect={() => void exportFile("csv")}>CSV</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-16 rounded-xl" />)}</div>
      ) : error || history.error || cancelled.error ? (
        <p className="text-destructive">Erro ao carregar as vendas.</p>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card p-12 text-center">
          <ShoppingCart className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-3 font-semibold">{rows.length ? "Nenhuma venda com esses filtros" : "Nenhuma venda registrada"}</p>
          {!rows.length && perms.registerSales && <Button asChild className="mt-4"><Link to="/app/vendas/nova" search={{ device: undefined }}>Registrar a primeira venda</Link></Button>}
        </div>
      ) : (
        <>
          <div className="hidden overflow-x-auto rounded-xl border bg-card lg:block">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-muted-foreground">{["Cód.", "Cliente", "Vendedor", "Data da venda", "Tipo de venda"].map((h) => <th key={h} className="px-3 py-3 font-medium">{h}</th>)}<th className="px-3 py-3 text-right font-medium">Valor (R$)</th><th className="px-3 py-3 font-medium">Status</th><th className="px-3 py-3"><span className="sr-only">Ações</span></th></tr></thead>
              <tbody>{shown.map((r) => (
                <tr key={`${r.kind}-${r.id}`} className="border-b last:border-0 hover:bg-muted/40">
                  <td className="whitespace-nowrap px-3 py-3"><span className="block">{r.code}</span><span className="text-xs text-muted-foreground">{r.kind === "gestao" ? "Gestão MLI" : "Mercado Phone"}</span></td>
                  <td className="px-3 py-3">{clientLink(r)}</td><td className="px-3 py-3">{r.seller}</td><td className="whitespace-nowrap px-3 py-3">{r.when}</td><td className="px-3 py-3">{r.type || "—"}</td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-semibold">{formatCents(r.totalCents)}</td><td className="px-3 py-3"><div className="flex flex-wrap gap-1">{statusBadge(r)}</div></td>
                  <td className="px-3 py-3"><div className="flex justify-end gap-2"><SaleActionsMenu row={r} /><SaleInvoiceMenu row={r} /></div></td>
                </tr>))}</tbody>
            </table>
          </div>
          <ul className="space-y-2 lg:hidden">{shown.map((r) => (
            <li key={`${r.kind}-${r.id}`} className="rounded-xl border bg-card p-4">
              <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="break-words">{clientLink(r)}</p><p className="text-xs text-muted-foreground">{[r.code, r.kind === "gestao" ? "Gestão MLI" : "Mercado Phone", r.when, r.seller, r.type].filter((x) => x && x !== "—").join(" · ")}</p></div><p className="shrink-0 font-display font-semibold">{formatCents(r.totalCents)}</p></div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2"><div className="flex flex-wrap gap-1">{statusBadge(r)}</div><div className="flex gap-2"><SaleActionsMenu row={r} /><SaleInvoiceMenu row={r} /></div></div>
            </li>))}</ul>
          {filtered.length > limit && <div className="mt-4 text-center"><Button variant="outline" onClick={() => setLimit((n) => n + PAGE)}>Mostrar mais ({filtered.length - limit})</Button></div>}
        </>
      )}
    </div>
  );
}
