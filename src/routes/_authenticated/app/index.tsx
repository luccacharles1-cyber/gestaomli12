import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useMemo, useState } from "react";
import {
  ShoppingCart, Smartphone, CheckCircle2, Circle, Info,
  TrendingUp, Coins, ClipboardList, PackageOpen, ShoppingBag, HandCoins, Percent, Sparkles,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { stockCapitalCents } from "@/lib/devices";
import { accountBalanceCents, installmentStatus, type FinancialAccount, type FinancialEntry } from "@/lib/finance";
import { formatCents, toCents } from "@/lib/money";
import { lastMonths, latestSales, monthProjection, profitPercent, type GestaoSaleInput, type HistoricalSaleInput, type LatestSale } from "@/lib/dashboard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { todayISO } from "@/lib/format";
import { safeHref } from "@/lib/safe-url";

export const Route = createFileRoute("/_authenticated/app/")({
  head: () => ({ meta: [{ title: "Início — MLI Gestão" }, { name: "description", content: "Resumo da sua loja." }, { property: "og:title", content: "Início — MLI Gestão" }, { property: "og:description", content: "Resumo da sua loja." },{property:"og:type",content:"website"},{name:"twitter:card",content:"summary"}] }),
  component: Dashboard,
});

type Range = { gte: string; lte: string };

/**
 * Indicadores de vendas de um intervalo: vendas do Gestão + histórico importado do Mercado Phone.
 * O histórico entra em faturamento, quantidade, produtos e ticket; no lucro só o lucro conhecido
 * (informado ou calculado pelos custos), nunca estimado.
 */
async function loadSalesMetrics(storeId: string, range: Range, viewCosts: boolean) {
  const fromDay = range.gte.slice(0, 10), toDay = range.lte.slice(0, 10);
  const [sales, soldItems, soldProducts, history, historyProfit, unitsDevices, unitsHistory] = await Promise.all([
    supabase.from("sales").select("id, total").eq("store_id", storeId).eq("status", "concluida").gte("created_at", range.gte).lte("created_at", range.lte),
    supabase.from("sale_items").select("device_id, sales!inner(store_id, status, created_at)").eq("sales.store_id", storeId).eq("sales.status", "concluida").gte("sales.created_at", range.gte).lte("sales.created_at", range.lte),
    supabase.from("sale_product_items").select("quantity, sale_product_costs(unit_cost), sales!inner(status, created_at)").eq("store_id", storeId).eq("sales.status", "concluida").gte("sales.created_at", range.gte).lte("sales.created_at", range.lte),
    supabase.from("historical_sales").select("id, total").eq("store_id", storeId).gte("sold_on", fromDay).lte("sold_on", toDay),
    viewCosts ? supabase.rpc("historical_profit_summary", { _store_id: storeId, _from: fromDay, _to: toDay }) : Promise.resolve({ data: null }),
    supabase.from("sale_items").select("sale_id, sales!inner(store_id, status, created_at)", { count: "exact", head: true }).eq("sales.store_id", storeId).eq("sales.status", "concluida").gte("sales.created_at", range.gte).lte("sales.created_at", range.lte),
    supabase.from("historical_sale_items").select("quantity, historical_sales!inner(sold_on)").eq("store_id", storeId).gte("historical_sales.sold_on", fromDay).lte("historical_sales.sold_on", toDay),
  ]);
  const deviceIds = [...new Set((soldItems.data ?? []).map((i) => i.device_id))];
  const costs = viewCosts && deviceIds.length
    ? await supabase.from("device_costs").select("device_id, total_cost").eq("store_id", storeId).in("device_id", deviceIds)
    : { data: [] as Array<{ device_id: string; total_cost: number | null }> };
  const costMap = new Map((costs.data ?? []).map((c) => [c.device_id, c.total_cost]));

  const gestaoRevenue = (sales.data ?? []).reduce((a, s) => a + toCents(s.total), 0);
  const historyRevenue = (history.data ?? []).reduce((a, s) => a + toCents(s.total), 0);
  const hp = (historyProfit.data ?? null) as { sales: number; with_profit: number; profit: number | string; revenue_with_profit: number | string } | null;
  const gestaoProfit = gestaoRevenue
    - (soldItems.data ?? []).reduce((a, i) => a + toCents(costMap.get(i.device_id) ?? null), 0)
    - (soldProducts.data ?? []).reduce((a, i) => a + toCents(i.sale_product_costs?.unit_cost ?? null) * i.quantity, 0);
  const gestaoCount = sales.data?.length ?? 0;
  const historyCount = history.data?.length ?? 0;
  return {
    revenue: gestaoRevenue + historyRevenue,
    historyRevenue,
    count: gestaoCount + historyCount,
    historyCount,
    units: (unitsDevices.count ?? 0)
      + (soldProducts.data ?? []).reduce((a, i) => a + (i.quantity ?? 0), 0)
      + (unitsHistory.data ?? []).reduce((a, i) => a + (i.quantity ?? 0), 0),
    unitsHistory: (unitsHistory.data ?? []).reduce((a, i) => a + (i.quantity ?? 0), 0),
    profit: viewCosts ? gestaoProfit + (hp ? toCents(hp.profit) : 0) : null,
    historyProfit: hp ? toCents(hp.profit) : 0,
    historyWithProfit: hp?.with_profit ?? 0,
    // Vendas e faturamento com lucro conhecido: base do lucro médio e do percentual.
    salesWithProfit: gestaoCount + (hp?.with_profit ?? 0),
    revenueWithProfit: gestaoRevenue + (hp ? toCents(hp.revenue_with_profit) : 0),
  };
}

/** As últimas vendas do intervalo, com produtos, vendedor e lucro de cada uma (lucro só para quem vê custos). */
async function loadLatestSales(storeId: string, range: Range, viewCosts: boolean, limit: number): Promise<LatestSale[]> {
  const [sales, history, team] = await Promise.all([
    supabase.from("sales")
      .select("id, created_at, receipt_number, seller_id, items_total, discount, total, clients(name), sale_items(device_id, devices(model, storage, color, imei1)), sale_product_items(name, quantity, sale_product_costs(unit_cost))")
      .eq("store_id", storeId).eq("status", "concluida").gte("created_at", range.gte).lte("created_at", range.lte)
      .order("created_at", { ascending: false }).limit(limit),
    supabase.from("historical_sales")
      .select("id, sold_on, source_sale_id, seller_name, client_name, items_total, discount, total, clients(name), historical_sale_items(id, description, quantity, position)")
      .eq("store_id", storeId).gte("sold_on", range.gte.slice(0, 10)).lte("sold_on", range.lte.slice(0, 10))
      .order("sold_on", { ascending: false }).order("source_sale_id", { ascending: false }).limit(limit),
    supabase.from("store_members").select("user_id, email").eq("store_id", storeId),
  ]);
  if (sales.error) throw sales.error;
  if (history.error) throw history.error;
  const gSales = sales.data ?? [];
  const hSales = history.data ?? [];
  const deviceIds = gSales.flatMap((s) => (s.sale_items ?? []).map((i) => i.device_id));
  const histIds = hSales.map((h) => h.id);
  const itemIds = hSales.flatMap((h) => (h.historical_sale_items ?? []).map((i) => i.id));
  const [devCosts, profits, itemCosts] = viewCosts
    ? await Promise.all([
        deviceIds.length ? supabase.from("device_costs").select("device_id, total_cost").eq("store_id", storeId).in("device_id", deviceIds) : Promise.resolve({ data: [] as Array<{ device_id: string; total_cost: number | null }> }),
        histIds.length ? supabase.from("historical_sale_profits").select("historical_sale_id, profit").eq("store_id", storeId).in("historical_sale_id", histIds) : Promise.resolve({ data: [] as Array<{ historical_sale_id: string; profit: number }> }),
        itemIds.length ? supabase.from("historical_sale_item_costs").select("item_id, unit_cost").eq("store_id", storeId).in("item_id", itemIds) : Promise.resolve({ data: [] as Array<{ item_id: string; unit_cost: number }> }),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }];
  const devCost = new Map((devCosts.data ?? []).map((c) => [c.device_id, c.total_cost]));
  const profitOf = new Map((profits.data ?? []).map((p) => [p.historical_sale_id, p.profit]));
  const itemCost = new Map((itemCosts.data ?? []).map((c) => [c.item_id, c.unit_cost]));
  // Vendedor do Gestão: o e-mail do membro, sem o domínio.
  const sellerOf = new Map((team.data ?? []).map((m) => [m.user_id, (m.email ?? "").split("@")[0] ?? ""]));

  const gestao: GestaoSaleInput[] = gSales.map((s) => ({
    id: s.id, created_at: s.created_at, receipt_number: s.receipt_number,
    seller: s.seller_id ? sellerOf.get(s.seller_id) ?? "" : "",
    client: s.clients?.name ?? "Cliente não identificado",
    items_total: s.items_total, discount: s.discount, total: s.total,
    devices: (s.sale_items ?? []).map((i) => ({
      label: [i.devices?.model ?? "Aparelho", i.devices?.storage, i.devices?.color].filter(Boolean).join(" ") + (i.devices?.imei1 ? ` · IMEI ${i.devices.imei1}` : ""),
      cost: devCost.has(i.device_id) ? devCost.get(i.device_id) ?? null : null,
    })),
    products: (s.sale_product_items ?? []).map((p) => ({ name: p.name, quantity: p.quantity, unit_cost: p.sale_product_costs?.unit_cost ?? null })),
  }));
  const hist: HistoricalSaleInput[] = hSales.map((h) => ({
    id: h.id, sold_on: h.sold_on, source_sale_id: h.source_sale_id, seller: h.seller_name,
    client: h.clients?.name ?? h.client_name,
    items_total: h.items_total, discount: h.discount, total: h.total,
    items: [...(h.historical_sale_items ?? [])].sort((a, b) => a.position - b.position)
      .map((i) => ({ description: i.description, quantity: i.quantity, unit_cost: itemCost.has(i.id) ? itemCost.get(i.id) ?? null : null })),
    informedProfit: profitOf.has(h.id) ? profitOf.get(h.id) ?? null : null,
  }));
  return latestSales(gestao, hist, viewCosts, limit);
}

const PERIODS = [
  { value: "hoje", label: "Hoje" }, { value: "7d", label: "7 dias" }, { value: "mes", label: "Este mês" }, { value: "custom", label: "Período" },
] as const;
// Filtro ativo no dourado: suave no claro, cheio no escuro (como nas referências).
const PERIOD_ITEM = "h-9 rounded-lg border bg-card px-3.5 text-sm shadow-sm hover:bg-muted hover:text-foreground data-[state=on]:border-gold/60 data-[state=on]:bg-gold-soft data-[state=on]:font-semibold data-[state=on]:text-foreground dark:data-[state=on]:bg-gold dark:data-[state=on]:text-gold-foreground";

const PERIOD_TITLE: Record<string, string> = { hoje: "Dashboard diário de vendas", "7d": "Vendas dos últimos 7 dias", mes: "Vendas do mês", custom: "Vendas do período" };

function Dashboard() {
  const { store, perms } = useStore();
  const [period, setPeriod] = useState("hoje");
  const [from, setFrom] = useState(todayISO());
  const [to, setTo] = useState(todayISO());
  const [finView, setFinView] = useState<"competencia" | "caixa">("competencia");
  const today = todayISO();

  const range = useMemo(() => {
    let f = from, t = to;
    if (period === "hoje") { f = today; t = today; }
    else if (period === "7d") { f = new Date(Date.now() - 6 * 86400000).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }); t = today; }
    else if (period === "mes") { f = `${today.slice(0, 7)}-01`; t = today; }
    return { gte: `${f}T00:00:00-03:00`, lte: `${t}T23:59:59.999-03:00` };
  }, [period, from, to, today]);
  // Mês corrente até hoje: base da "Projeção do mês", qualquer que seja o período escolhido.
  const monthRange = useMemo(() => ({ gte: `${today.slice(0, 7)}-01T00:00:00-03:00`, lte: `${today}T23:59:59.999-03:00` }), [today]);

  // Atualização ao vivo: as vendas do Mercado Phone chegam pela tarefa agendada a cada 3 min.
  const live = { refetchInterval: 60_000, refetchOnWindowFocus: true } as const;
  const { data: m } = useQuery({
    queryKey: ["dashboard-sales", store.id, perms.viewCosts, range.gte, range.lte],
    queryFn: () => loadSalesMetrics(store.id, range, perms.viewCosts),
    ...live,
  });
  const { data: month } = useQuery({
    queryKey: ["dashboard-sales", store.id, perms.viewCosts, monthRange.gte, monthRange.lte],
    queryFn: () => loadSalesMetrics(store.id, monthRange, perms.viewCosts),
    ...live,
  });
  const latest = useQuery({
    queryKey: ["dashboard-latest", store.id, perms.viewCosts, range.gte, range.lte],
    queryFn: () => loadLatestSales(store.id, range, perms.viewCosts, 10),
    ...live,
  });

  const { data } = useQuery({
    queryKey: ["dashboard", store.id, perms.viewCosts, perms.viewFinance],
    ...live,
    queryFn: async () => {
      const [devices, photos, costs, accessories, accCosts, members, highlights, finAccounts, finEntries, finInstallments] = await Promise.all([
        supabase.from("devices").select("id, status, archived_at").eq("store_id", store.id),
        supabase.from("device_photos").select("device_id").eq("store_id", store.id),
        perms.viewCosts ? supabase.from("device_costs").select("device_id, total_cost").eq("store_id", store.id) : Promise.resolve({ data: [] }),
        supabase.from("accessories").select("id, quantity, archived, archived_at").eq("store_id", store.id),
        perms.viewCosts ? supabase.from("accessory_costs").select("accessory_id, unit_cost").eq("store_id", store.id) : Promise.resolve({ data: [] }),
        supabase.from("store_members").select("id").eq("store_id", store.id),
        supabase.from("highlights").select("*").eq("active", true).order("position"),
        perms.viewFinance ? supabase.from("financial_accounts").select("*").eq("store_id", store.id) : Promise.resolve({ data: [] }),
        perms.viewFinance ? supabase.from("financial_entries").select("kind, status, amount, paid_amount, account_id, due_date, competence_date, paid_at, is_transfer, is_equity, contract_id").eq("store_id", store.id) : Promise.resolve({ data: [] }),
        perms.viewFinance ? supabase.from("credit_installments").select("amount, paid_amount, due_date, status, credit_contracts!inner(store_id, status)").eq("store_id", store.id).eq("credit_contracts.status", "ativo") : Promise.resolve({ data: [] }),
      ]);
      const costMap = new Map((costs.data ?? []).map((c) => [c.device_id, c.total_cost]));
      const accMap = new Map((accCosts.data ?? []).map((c) => [c.accessory_id, c.unit_cost]));
      // Aparelhos excluídos do estoque (archived_at) não contam no estoque nem nas pendências.
      const devs = (devices.data ?? []).filter((d) => !d.archived_at);
      const withPhoto = new Set((photos.data ?? []).map((p) => p.device_id));
      return {
        // Capital separado: aparelhos em estoque e acessórios (quantidade × custo unitário).
        capitalDevices: perms.viewCosts ? stockCapitalCents(devs.map((d) => ({ status: d.status, total_cost: costMap.get(d.id) ?? null }))) : null,
        capitalAccessories: perms.viewCosts
          ? stockCapitalCents([], (accessories.data ?? []).map((a) => ({ quantity: a.quantity, unit_cost: accMap.get(a.id) ?? null })))
          : null,
        capital: perms.viewCosts
          ? stockCapitalCents(
              devs.map((d) => ({ status: d.status, total_cost: costMap.get(d.id) ?? null })),
              (accessories.data ?? []).map((a) => ({ quantity: a.quantity, unit_cost: accMap.get(a.id) ?? null })),
            )
          : null,
        available: devs.filter((d) => d.status === "disponivel").length,
        // Acessórios disponíveis: cadastros ativos com saldo, e o total de unidades.
        accAvailable: (accessories.data ?? []).filter((a) => !a.archived && !a.archived_at && a.quantity > 0).length,
        accUnits: (accessories.data ?? []).filter((a) => !a.archived && !a.archived_at).reduce((t, a) => t + (a.quantity ?? 0), 0),
        inReview: devs.filter((d) => d.status === "em_conferencia").length,
        noPhoto: devs.filter((d) => !d.archived_at && !["vendido", "devolvido_fornecedor"].includes(d.status) && !withPhoto.has(d.id)).length,
        noCost: perms.viewCosts ? devs.filter((d) => !d.archived_at && !costMap.has(d.id)).length : 0,
        totalDevices: devs.length,
        members: members.data?.length ?? 1,
        highlights: highlights.data ?? [],
        finAccounts: (finAccounts.data ?? []) as FinancialAccount[],
        finEntries: (finEntries.data ?? []) as FinancialEntry[],
        finInstallments: (finInstallments.data ?? []) as Array<{ amount: number | string; paid_amount: number | string; due_date: string; status: string }>,
      };
    },
  });

  // Indicadores do período e médias (lucro médio e percentual só sobre vendas com lucro conhecido).
  const ticket = m && m.count > 0 ? Math.round(m.revenue / m.count) : null;
  const avgProfit = m && m.profit != null && m.salesWithProfit > 0 ? Math.round(m.profit / m.salesWithProfit) : null;
  const pct = m ? profitPercent(m.profit, m.revenueWithProfit) : null;
  const proj = (v: number | null | undefined) => monthProjection(v ?? null, today);
  const historyMissingProfit = m ? m.historyCount - m.historyWithProfit : 0;
  const historyNote = m && m.historyCount > 0
    ? `Inclui ${m.historyCount} venda(s) do Mercado Phone (${formatCents(m.historyRevenue)} · ${m.unitsHistory} produto(s))` +
      (perms.viewCosts ? (historyMissingProfit > 0 ? `; ${historyMissingProfit} ainda sem lucro informado — o lucro médio e o percentual consideram só as vendas com lucro conhecido.` : ".") : ".")
    : undefined;

  const fin = useMemo(() => {
    if (!perms.viewFinance || !data) return null;
    const entries = data.finEntries;
    const saldo = data.finAccounts.filter((a) => a.active).reduce((acc, a) => acc + accountBalanceCents(a, entries, a.id, toCents), 0);
    const open = entries.filter((e) => e.status === "pendente" || e.status === "parcial");
    const aReceber = open.filter((e) => e.kind === "entrada").reduce((a, e) => a + toCents(e.amount) - toCents(e.paid_amount), 0);
    const aPagar = open.filter((e) => e.kind === "saida").reduce((a, e) => a + toCents(e.amount) - toCents(e.paid_amount), 0);
    const credAtraso = data.finInstallments.filter((i) => installmentStatus(i, today) === "vencido").reduce((a, i) => a + toCents(i.amount) - toCents(i.paid_amount), 0);
    const inPeriod = (d: string | null) => !!d && d >= range.gte.slice(0, 10) && d <= range.lte.slice(0, 10);
    const operational = entries.filter((e) => !e.is_transfer && !e.is_equity && e.status !== "cancelado" && e.status !== "estornado");
    const netComp = operational.filter((e) => inPeriod(e.competence_date)).reduce((a, e) => a + (e.kind === "entrada" ? toCents(e.amount) : -toCents(e.amount)), 0);
    const netCaixa = operational.filter((e) => e.status === "pago" && inPeriod(e.paid_at)).reduce((a, e) => a + (e.kind === "entrada" ? toCents(e.paid_amount) : -toCents(e.paid_amount)), 0);
    return { saldo, aReceber, aPagar, credAtraso, netComp, netCaixa };
  }, [data, perms.viewFinance, range, today]);

  const checklist = [
    { done: !!(store.document && store.phone && store.address), label: "Completar dados da loja", to: "/app/configuracoes" as const },
    { done: !!store.logo_path, label: "Enviar logo da loja", to: "/app/configuracoes" as const },
    { done: !!store.warranty_text, label: "Cadastrar condições de garantia", to: "/app/configuracoes" as const },
    { done: (data?.totalDevices ?? 0) > 0, label: "Cadastrar o primeiro aparelho", to: "/app/estoque/novo" as const },
    { done: (data?.members ?? 1) > 1, label: "Convidar a equipe", to: "/app/configuracoes" as const },
  ];
  const showChecklist = checklist.some((c) => !c.done);

  const pending = [
    data?.inReview ? { text: `${data.inReview} aparelho(s) em conferência`, to: "/app/estoque" as const } : null,
    data?.noPhoto ? { text: `${data.noPhoto} aparelho(s) em estoque sem fotos`, to: "/app/estoque" as const } : null,
    data?.noCost ? { text: `${data.noCost} aparelho(s) sem custo informado`, to: "/app/estoque" as const } : null,
  ].filter(Boolean) as Array<{ text: string; to: "/app/estoque" }>;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold sm:text-3xl">Visão geral</h1>
          <p className="mt-1 text-sm text-muted-foreground first-letter:uppercase">
            {new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", weekday: "long", day: "numeric", month: "long" })} · {PERIOD_TITLE[period]}
          </p>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <ToggleGroup type="single" value={period} onValueChange={(v) => v && setPeriod(v)} className="flex-wrap gap-1.5" aria-label="Período dos indicadores">
            {PERIODS.map((p) => (
              <ToggleGroupItem key={p.value} value={p.value} className={PERIOD_ITEM}>{p.label}</ToggleGroupItem>
            ))}
          </ToggleGroup>
          {period === "custom" && (
            <div className="flex gap-1.5">
              <Input type="date" aria-label="Data inicial" className="h-9 w-[9.5rem] bg-card" value={from} onChange={(e) => setFrom(e.target.value)} />
              <Input type="date" aria-label="Data final" className="h-9 w-[9.5rem] bg-card" value={to} onChange={(e) => setTo(e.target.value)} />
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:flex">
        <MainAction icon={ShoppingCart} label="Nova venda" to="/app/vendas/nova" disabled={!perms.registerSales} variant="brand" />
        <MainAction icon={Smartphone} label="Cadastrar aparelho" to="/app/estoque/novo" disabled={!perms.manageInventory} variant="brand-outline" />
      </div>

      <section aria-label="Indicadores do período" className="space-y-3">
        <div className={`grid grid-cols-2 gap-3 ${perms.viewCosts ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
          <SalesCard icon={TrendingUp} label="Faturamento" value={m ? <Money cents={m.revenue} /> : "…"} projection={month ? formatCents(proj(month.revenue) ?? 0) : undefined} />
          {perms.viewCosts && <SalesCard icon={Coins} label="Lucro" value={m?.profit != null ? <Money cents={m.profit} /> : "…"} projection={month?.profit != null ? formatCents(proj(month.profit) ?? 0) : undefined} />}
          <SalesCard icon={ClipboardList} label="Vendas realizadas" value={m ? String(m.count) : "…"} projection={month ? String(proj(month.count) ?? 0) : undefined} />
          <SalesCard icon={PackageOpen} label="Produtos vendidos" value={m ? String(m.units) : "…"} projection={month ? String(proj(month.units) ?? 0) : undefined} />
        </div>
        <MonthlyChart storeId={store.id} viewCosts={perms.viewCosts} today={today} />
        <div className={`grid grid-cols-1 gap-3 ${perms.viewCosts ? "sm:grid-cols-3" : ""}`}>
          <SalesCard icon={ShoppingBag} label="Ticket médio" value={ticket != null ? <Money cents={ticket} /> : "—"} />
          {perms.viewCosts && <SalesCard icon={HandCoins} label="Lucro médio por venda" value={avgProfit != null ? <Money cents={avgProfit} /> : "—"} />}
          {perms.viewCosts && (
            <SalesCard icon={Percent} label="Percentual de lucro" value={pct != null ? <>{pct.toFixed(1).replace(".", ",")}<span className="ml-0.5 text-base font-normal text-muted-foreground">%</span></> : "—"}>
              <Progress value={Math.max(0, Math.min(100, pct ?? 0))} className="mt-3 h-2 bg-muted [&>div]:bg-gold" aria-label="Percentual de lucro" />
            </SalesCard>
          )}
        </div>
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold" aria-hidden="true" />Projeção do mês pelo ritmo de {today.slice(8, 10).replace(/^0/, "")} dia(s) de vendas.
        </p>
        {historyNote && <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{historyNote}</p>}
      </section>

      <section className="rounded-xl border bg-card shadow-sm">
        <div className="flex items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
          <h2 className="font-semibold">Últimas vendas realizadas</h2>
          <Link to="/app/vendas" className="shrink-0 text-xs text-muted-foreground hover:underline">Ver todas</Link>
        </div>
        <div className="p-3 sm:p-4">
          <LatestSalesTable rows={latest.data} loading={latest.isLoading} error={latest.error} showProfit={perms.viewCosts} />
        </div>
      </section>

      <section>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Posição atual</h2>
          {perms.viewFinance && (
            <ToggleGroup type="single" value={finView} onValueChange={(v) => v && setFinView(v as "competencia" | "caixa")} variant="outline" size="sm">
              <ToggleGroupItem value="competencia" className="text-xs">Competência</ToggleGroupItem>
              <ToggleGroupItem value="caixa" className="text-xs">Caixa</ToggleGroupItem>
            </ToggleGroup>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {perms.viewCosts && <Kpi label="Capital em estoque" value={data?.capital != null ? formatCents(data.capital) : "…"} highlight note={data?.capitalDevices != null && data.capitalAccessories != null ? `Aparelhos ${formatCents(data.capitalDevices)} · Acessórios ${formatCents(data.capitalAccessories)}` : undefined} />}
          <Kpi label="Aparelhos disponíveis" value={String(data?.available ?? "…")} />
          <Kpi label="Acessórios disponíveis" value={String(data?.accAvailable ?? "…")} note={data ? `${data.accUnits} unidade(s) em estoque` : undefined} />
          {perms.viewFinance && <Kpi label="Resultado líquido gerencial" value={fin ? formatCents(finView === "competencia" ? fin.netComp : fin.netCaixa) : "…"} note={finView === "competencia" ? "Por competência, no período escolhido" : "Fluxo de caixa, no período escolhido"} />}
          {perms.viewFinance && <Kpi label="Saldo disponível" value={fin ? formatCents(fin.saldo) : "…"} />}
          {perms.viewFinance && <Kpi label="A receber / a pagar" value={fin ? `${formatCents(fin.aReceber)} / ${formatCents(fin.aPagar)}` : "…"} />}
          {perms.viewFinance && <Kpi label="Crediário em atraso" value={fin ? formatCents(fin.credAtraso) : "…"} />}
        </div>
        {perms.viewFinance && (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />Resultado líquido gerencial = entradas operacionais menos saídas operacionais (taxas, despesas, comissões). Transferências entre contas e aportes/retiradas de sócios não entram no cálculo, e o custo do aparelho vendido já está no lucro — não é descontado de novo.
          </p>
        )}
      </section>

      {!!data?.highlights.length && (
        <section className="flex snap-x gap-3 overflow-x-auto pb-1">
          {data.highlights.map((h) => (
            <div key={h.id} className="flex min-w-[280px] snap-start items-center gap-3 rounded-xl border bg-card p-3">
              {h.image_url && <img src={h.image_url} alt="" className="h-14 w-14 rounded-md object-cover" />}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="truncate text-sm font-semibold">{h.title}</p>
                  {h.sponsored && <Badge variant="outline" className="text-[10px]">Patrocinado</Badge>}
                </div>
                {h.body && <p className="line-clamp-2 text-xs text-muted-foreground">{h.body}</p>}
              </div>
              {safeHref(h.cta_url) && <Button asChild size="sm" variant="outline"><a href={safeHref(h.cta_url)} target="_blank" rel="noopener noreferrer">{h.cta_label || "Ver"}</a></Button>}
            </div>
          ))}
        </section>
      )}

      <section className="rounded-xl border bg-card p-5">
        <h2 className="mb-3 font-semibold">{showChecklist ? "Configure sua loja" : "Pendências"}</h2>
        {showChecklist && (
          <ul className="mb-4 space-y-2">
            {checklist.map((c) => (
              <li key={c.label}>
                <Link to={c.to} className="flex items-center gap-2 text-sm hover:underline">
                  {c.done ? <CheckCircle2 className="h-4 w-4 text-success" /> : <Circle className="h-4 w-4 text-muted-foreground" />}
                  <span className={c.done ? "text-muted-foreground line-through" : ""}>{c.label}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {pending.length ? (
          <ul className="space-y-2">{pending.map((p) => <li key={p.text}><Link to={p.to} className="text-sm hover:underline">• {p.text}</Link></li>)}</ul>
        ) : !showChecklist && <p className="text-sm text-muted-foreground">Nenhuma pendência no momento.</p>}
      </section>
    </div>
  );
}

/** Faturamento dos últimos 6 meses (Gestão + histórico do Mercado Phone); o mês atual é parcial. */
function MonthlyChart({ storeId, viewCosts, today }: { storeId: string; viewCosts: boolean; today: string }) {
  const months = useMemo(() => lastMonths(today, 6), [today]);
  const results = useQueries({
    queries: months.map((mo) => {
      const range = { gte: `${mo.from}T00:00:00-03:00`, lte: `${mo.to}T23:59:59.999-03:00` };
      return {
        // Mesma chave dos indicadores: o mês atual é compartilhado com a "Projeção do mês".
        queryKey: ["dashboard-sales", storeId, viewCosts, range.gte, range.lte],
        queryFn: () => loadSalesMetrics(storeId, range, viewCosts),
        staleTime: mo.partial ? 0 : 5 * 60_000,
        refetchInterval: mo.partial ? 60_000 : false as const,
      };
    }),
  });
  const rows = months.map((mo, i) => {
    const r = results[i]?.data;
    return { label: mo.label, partial: mo.partial, revenue: r ? r.revenue / 100 : 0, profit: r?.profit != null ? r.profit / 100 : null, count: r?.count ?? 0 };
  });
  const loading = results.some((r) => r.isLoading);
  const compact = (v: number) => new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 }).format(v);
  return (
    <div className="rounded-xl border bg-card shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 border-b px-4 py-3 sm:px-5">
        <h2 className="font-semibold">Faturamento por mês</h2>
        <span className="text-xs text-muted-foreground">Últimos 6 meses · mês atual até hoje</span>
      </div>
      <div className="px-2 pb-2 pt-4 sm:px-4">
      {loading ? (
        <div className="h-[220px] animate-pulse rounded-lg bg-muted/50 sm:h-[260px]" />
      ) : (
        <div className="h-[220px] sm:h-[260px]" role="img" aria-label={`Faturamento por mês: ${rows.map((r) => `${r.label} ${formatCents(Math.round(r.revenue * 100))}`).join("; ")}`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap="30%">
              <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="0" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
              <YAxis width={44} tickLine={false} axisLine={false} tickFormatter={compact} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
              <Tooltip
                cursor={{ fill: "var(--muted)", opacity: 0.6 }}
                content={({ active, payload }) => {
                  const row = active ? (payload?.[0]?.payload as (typeof rows)[number] | undefined) : undefined;
                  if (!row) return null;
                  return (
                    <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                      <p className="mb-1 font-semibold">{row.label}{row.partial ? " (até hoje)" : ""}</p>
                      <p>Faturamento <b>{formatCents(Math.round(row.revenue * 100))}</b></p>
                      {viewCosts && <p>Lucro <b>{row.profit != null ? formatCents(Math.round(row.profit * 100)) : "—"}</b></p>}
                      <p>Vendas <b>{row.count}</b></p>
                    </div>
                  );
                }}
              />
              <Bar dataKey="revenue" name="Faturamento" fill="var(--gold)" radius={[4, 4, 0, 0]} maxBarSize={64} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
      </div>
    </div>
  );
}

/** Valor em reais com o "R$" menor, como nos cartões do Mercado Phone. */
function Money({ cents }: { cents: number }) {
  const text = formatCents(cents);
  const neg = text.startsWith("-");
  return <><span className="mr-1 text-[0.6em] font-semibold">{neg ? "-R$" : "R$"}</span>{text.replace(/^-?R\$\s?/, "")}</>;
}

function SalesCard({ icon: Icon, label, value, projection, children }: { icon: typeof TrendingUp; label: string; value: React.ReactNode; projection?: string | undefined; children?: React.ReactNode }) {
  return (
    // @container: ícone ao lado do texto quando o card é largo; em cima só nos cards estreitos (celular, 2 colunas).
    <div className="@container min-w-0 rounded-xl border bg-card p-4 shadow-sm sm:p-5">
      <div className="flex flex-col gap-3 @[15rem]:flex-row @[15rem]:items-start @[15rem]:gap-4">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-gold-soft text-gold dark:bg-transparent"><Icon className="h-5 w-5" aria-hidden="true" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm text-muted-foreground">{label}</p>
          <p className="mt-1 break-words font-display text-xl font-bold tabular-nums sm:text-[1.75rem] sm:leading-tight">{value}</p>
          {projection !== undefined && (
            <span className="mt-3 inline-flex max-w-full flex-wrap items-center gap-x-1.5 rounded-lg border bg-muted/50 px-2 py-1 text-[11px] text-muted-foreground">
              <Sparkles className="h-3 w-3 shrink-0 text-gold" aria-hidden="true" />Projeção do mês <b className="font-semibold text-foreground">{projection}</b>
            </span>
          )}
          {children}
        </div>
      </div>
    </div>
  );
}

function SaleLink({ row, children, className }: { row: LatestSale; children: React.ReactNode; className?: string }) {
  return row.historical
    ? <Link to="/app/vendas/historico/$id" params={{ id: row.id }} className={className}>{children}</Link>
    : <Link to="/app/vendas/$id" params={{ id: row.id }} className={className}>{children}</Link>;
}

function LatestSalesTable({ rows, loading, error, showProfit }: { rows: LatestSale[] | undefined; loading: boolean; error: unknown; showProfit: boolean }) {
  if (error) return <p role="alert" className="text-sm text-destructive">Não foi possível carregar as últimas vendas.</p>;
  if (loading) return <p className="text-sm text-muted-foreground">Carregando…</p>;
  if (!rows?.length) return <p className="text-sm text-muted-foreground">Nenhuma venda no período.</p>;
  const profit = (r: LatestSale) => (r.profitCents != null ? formatCents(r.profitCents) : "—");
  return (
    <>
      {/* Celular: um cartão por venda. */}
      <ul className="space-y-2 md:hidden">
        {rows.map((r) => (
          <li key={r.key}>
            <SaleLink row={r} className="block rounded-xl border bg-background/60 p-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{r.code} · {r.dateLabel}</span>
                {r.historical && <Badge variant="outline" className="shrink-0 text-[10px]">Mercado Phone</Badge>}
              </div>
              <p className="mt-1 truncate">{r.client}</p>
              <p className="line-clamp-2 text-xs text-muted-foreground">{r.products}</p>
              <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                <span>{r.seller}</span>
                <span>
                  <b className="text-sm text-foreground">{formatCents(r.totalCents)}</b>
                  {showProfit && <> · lucro {profit(r)}</>}
                </span>
              </div>
            </SaleLink>
          </li>
        ))}
      </ul>
      {/* Tela grande: tabela como no Mercado Phone. */}
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th className="px-2 py-2 font-medium">Cód. da venda</th>
              <th className="px-2 py-2 font-medium">Data da venda</th>
              <th className="px-2 py-2 font-medium">Vendedor</th>
              <th className="px-2 py-2 font-medium">Cliente</th>
              <th className="px-2 py-2 font-medium">Produto</th>
              <th className="px-2 py-2 text-right font-medium">Valor produtos</th>
              <th className="px-2 py-2 text-right font-medium">Desconto</th>
              <th className="px-2 py-2 text-right font-medium">Valor total</th>
              {showProfit && <th className="px-2 py-2 text-right font-medium">Lucro</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-b align-top last:border-0 hover:bg-muted/40">
                <td className="whitespace-nowrap px-2 py-3">
                  <SaleLink row={r} className="font-medium hover:underline">{r.code}</SaleLink>
                  {r.historical && <div><Badge variant="outline" className="mt-1 text-[10px]">Mercado Phone</Badge></div>}
                </td>
                <td className="whitespace-nowrap px-2 py-3">{r.dateLabel}</td>
                <td className="px-2 py-3">{r.seller}</td>
                <td className="px-2 py-3">{r.client}</td>
                <td className="min-w-[16rem] max-w-[24rem] px-2 py-3 text-xs text-muted-foreground"><span className="line-clamp-3">{r.products}</span></td>
                <td className="whitespace-nowrap px-2 py-3 text-right">{formatCents(r.itemsCents)}</td>
                <td className="whitespace-nowrap px-2 py-3 text-right">{formatCents(r.discountCents)}</td>
                <td className="whitespace-nowrap px-2 py-3 text-right font-medium">{formatCents(r.totalCents)}</td>
                {showProfit && <td className="whitespace-nowrap px-2 py-3 text-right">{profit(r)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Kpi({ label, value, note, highlight }: { label: string; value: string; note?: string | undefined; highlight?: boolean }) {
  return (
    <div className={`rounded-xl border p-4 ${highlight ? "border-gold/40 bg-gold-soft" : "bg-card"}`}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-display text-xl font-semibold">{value}</p>
      {note && <p className="mt-1 text-[11px] text-muted-foreground">{note}</p>}
    </div>
  );
}

function MainAction({ icon: Icon, label, to, disabled, variant }: { icon: typeof Smartphone; label: string; to: "/app/estoque/novo" | "/app/vendas/nova"; disabled?: boolean; variant: "brand" | "brand-outline" }) {
  const cls = "h-12 min-w-0 justify-start gap-3 whitespace-normal rounded-xl px-4 text-left text-sm sm:min-w-[13rem] sm:px-6 sm:text-base [&_svg]:size-5";
  if (disabled) return <Button variant={variant} className={cls} disabled title="Sem permissão para esta ação"><Icon aria-hidden="true" />{label}</Button>;
  return <Button asChild variant={variant} className={cls}><Link to={to}><Icon aria-hidden="true" />{label}</Link></Button>;
}
