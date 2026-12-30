import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { FileText, Plus, Search, ShoppingCart } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { PAYMENT_LABEL, SALE_STATUS_LABEL, type Sale } from "@/lib/sales";
import { formatBRL } from "@/lib/money";
import { showGestaoSale } from "@/lib/sales-list";
import { formatDate, formatDateTime } from "@/lib/format";
import { PageHeader } from "@/components/app/PageHeader";
import { CreateReceipt } from "@/components/app/CustomReceipt";
import { MercadoPhoneImport } from "@/components/app/MercadoPhoneImport";
import { SaleHistoryImport } from "@/components/app/SaleHistoryImport";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export const Route = createFileRoute("/_authenticated/app/vendas")({
  head: () => ({ meta: [{ title: "Vendas — MLI Gestão" }, { name: "description", content: "Vendas, trocas, pagamentos combinados e recibos." }, { property: "og:title", content: "Vendas — MLI Gestão" }, { property: "og:description", content: "Vendas, trocas, pagamentos combinados e recibos." }] }),
  component: Vendas,
});

type SaleRow = Sale & { clients: { name: string } | null; sale_payments: Array<{ method: keyof typeof PAYMENT_LABEL; amount: string | number }> };
type HistoryRow = { id: string; sold_on: string; client_name: string; total: number; seller_name: string | null; source_sale_id: string | null; clients: { name: string } | null };
// Data de ordenação comum: vendas do Gestão pelo horário; histórico pelo meio-dia do dia da venda.
const sortKey = (r: { kind: "gestao"; sale: SaleRow } | { kind: "historico"; sale: HistoryRow }) =>
  r.kind === "gestao" ? new Date(r.sale.created_at).getTime() : new Date(`${r.sale.sold_on}T12:00:00-03:00`).getTime();

function Vendas() {
  const { store, perms } = useStore();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("todas");
  const [origin, setOrigin] = useState("todas");

  const { data, isLoading, error } = useQuery({
    queryKey: ["sales", store.id],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sales")
        .select("*, clients(name), sale_payments(method, amount)")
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
        .select("id, sold_on, client_name, total, seller_name, source_sale_id, clients(name)")
        .eq("store_id", store.id)
        .order("sold_on", { ascending: false });
      if (error) throw error;
      return (data ?? []) as HistoryRow[];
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

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    const remoteBySale = new Map((mpImports.data ?? []).map((m) => [m.sale_id as string, String(m.remote_id)]));
    const historySourceIds = new Set((history.data ?? []).flatMap((h) => (h.source_sale_id ? [h.source_sale_id] : [])));
    const gestao = origin === "mercado_phone" ? [] : (data ?? []).filter((s) => {
      // Cópia cancelada de venda do Mercado Phone já presente no histórico: só no filtro "Canceladas".
      if (!showGestaoSale(s, status, remoteBySale, historySourceIds)) return false;
      if (term) {
        const hay = [s.clients?.name, s.receipt_number?.toString()].filter(Boolean).join(" ").toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    }).map((sale) => ({ kind: "gestao" as const, sale }));
    // O histórico só tem vendas concluídas.
    const hist = origin === "gestao" || status === "cancelada" ? [] : (history.data ?? []).filter((h) =>
      !term || [h.client_name, h.clients?.name, h.seller_name].filter(Boolean).join(" ").toLowerCase().includes(term),
    ).map((sale) => ({ kind: "historico" as const, sale }));
    return [...gestao, ...hist].sort((a, b) => sortKey(b) - sortKey(a));
  }, [data, history.data, mpImports.data, q, status, origin]);
  const total = (data?.length ?? 0) + (history.data?.length ?? 0);

  return (
    <div>
      <PageHeader
        title="Vendas"
        subtitle="Vendas concluídas, trocas e recebimentos."
        actions={<div className="flex flex-wrap gap-2"><CreateReceipt /><SaleHistoryImport />{perms.manageTeam && <Button asChild variant="outline"><Link to="/app/vendas/importar-pdf"><FileText className="mr-1 h-4 w-4" />Importar vendas por PDF</Link></Button>}{perms.registerSales && <Button asChild><Link to="/app/vendas/nova" search={{ device: undefined }}><Plus className="mr-1 h-4 w-4" />Nova venda</Link></Button>}</div>}
      />
      <MercadoPhoneImport />
      <div className="mb-4 grid gap-2 md:grid-cols-[1fr_auto_auto]">
        <div className="relative">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" placeholder="Buscar por cliente ou nº do recibo" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="md:w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="todas">Todas</SelectItem>
            <SelectItem value="concluida">Concluídas</SelectItem>
            <SelectItem value="cancelada">Canceladas</SelectItem>
          </SelectContent>
        </Select>
        <Select value={origin} onValueChange={setOrigin}>
          <SelectTrigger className="md:w-52" aria-label="Origem"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="todas">Todas as origens</SelectItem>
            <SelectItem value="gestao">Gestão MLI</SelectItem>
            <SelectItem value="mercado_phone">Mercado Phone (histórico)</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {isLoading || history.isLoading ? (
        <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-16 rounded-xl" />)}</div>
      ) : error || history.error ? (
        <p className="text-destructive">Erro ao carregar as vendas.</p>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card p-12 text-center">
          <ShoppingCart className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-3 font-semibold">{total ? "Nenhuma venda com esses filtros" : "Nenhuma venda registrada"}</p>
          {!total && perms.registerSales && <Button asChild className="mt-4"><Link to="/app/vendas/nova" search={{ device: undefined }}>Registrar a primeira venda</Link></Button>}
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((r) => r.kind === "historico" ? (
            <Link key={`h-${r.sale.id}`} to="/app/vendas/historico/$id" params={{ id: r.sale.id }} className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 transition-shadow hover:shadow-md">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{r.sale.clients?.name ?? r.sale.client_name}</p>
                <p className="text-xs text-muted-foreground">
                  Histórico · {formatDate(r.sale.sold_on)}{r.sale.seller_name ? ` · ${r.sale.seller_name}` : ""} · Pagamento não informado
                </p>
              </div>
              <Badge variant="outline">Mercado Phone</Badge>
              <Badge variant="secondary">{SALE_STATUS_LABEL.concluida}</Badge>
              <p className="font-display font-semibold">{formatBRL(r.sale.total)}</p>
            </Link>
          ) : (
            <Link key={r.sale.id} to="/app/vendas/$id" params={{ id: r.sale.id }} className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 transition-shadow hover:shadow-md">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{r.sale.clients?.name ?? "Cliente não identificado"}</p>
                <p className="text-xs text-muted-foreground">
                  Recibo nº {r.sale.receipt_number} · {formatDateTime(r.sale.created_at)}
                  {r.sale.sale_payments.length > 0 && ` · ${[...new Set(r.sale.sale_payments.map((p) => PAYMENT_LABEL[p.method]))].join(" + ")}`}
                </p>
              </div>
              {Number(r.sale.balance) > 0 && r.sale.status === "concluida" && (
                <Badge variant="secondary" className="bg-warning/20 text-warning-foreground">Saldo {formatBRL(r.sale.balance)}</Badge>
              )}
              {r.sale.status === "cancelada" && <Badge variant="secondary" className="bg-destructive/10 text-destructive">{SALE_STATUS_LABEL[r.sale.status]}</Badge>}
              <p className="font-display font-semibold">{formatBRL(r.sale.total)}</p>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
