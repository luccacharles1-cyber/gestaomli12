import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useMemo, useState } from "react";
import {
  ShoppingCart, Smartphone, CheckCircle2, Circle, Info, ChevronLeft, ChevronRight, MessageCircle,
  TrendingUp, Coins, ClipboardList, PackageOpen, ShoppingBag, HandCoins, Sparkles,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { stockCapitalCents } from "@/lib/devices";
import { accountBalanceCents, installmentStatus, type FinancialAccount, type FinancialEntry } from "@/lib/finance";
import { formatCents, toCents } from "@/lib/money";
import { dailyRevenue, lastMonths, latestSales, monthGrid, monthProjection, profitPercent, shiftMonth, type GestaoSaleInput, type HistoricalSaleInput, type LatestSale } from "@/lib/dashboard";
import { formatWhatsAppPhone } from "@/lib/lead-alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { todayISO } from "@/lib/format";
import { cn } from "@/lib/utils";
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

/** Faturamento por dia de um intervalo (dias de Brasília), Gestão + histórico do Mercado Phone. */
async function loadDaily(storeId: string, from: string, to: string) {
  const [sales, history] = await Promise.all([
    supabase.from("sales").select("created_at, total").eq("store_id", storeId).eq("status", "concluida")
      .gte("created_at", `${from}T00:00:00-03:00`).lte("created_at", `${to}T23:59:59.999-03:00`),
    supabase.from("historical_sales").select("sold_on, total").eq("store_id", storeId).gte("sold_on", from).lte("sold_on", to),
  ]);
  if (sales.error || history.error) throw new Error("Não foi possível carregar o faturamento por dia.");
  return dailyRevenue(from, to, sales.data ?? [], history.data ?? []);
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

  const fromDay = range.gte.slice(0, 10), toDay = range.lte.slice(0, 10);
  // Gráfico por dia: "Hoje" mostra a semana até hoje (um ponto só não forma curva); períodos longos, até 92 dias.
  const chartFrom = period === "hoje" ? addDays(today, -6) : fromDay < addDays(toDay, -91) ? addDays(toDay, -91) : fromDay;

  const actions = (
    <>
      <MainAction icon={ShoppingCart} label="Nova venda" to="/app/vendas/nova" disabled={!perms.registerSales} variant="brand" />
      <MainAction icon={Smartphone} label="Cadastrar aparelho" to="/app/estoque/novo" disabled={!perms.manageInventory} variant="brand-outline" />
    </>
  );

  return (
    <div className="mx-auto w-full max-w-[96rem] space-y-4">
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
          <div className="hidden gap-2 lg:flex">{actions}</div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:flex lg:hidden">{actions}</div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Linha 1: indicadores + curva do período (esquerda) e últimas vendas (direita, mesma altura). */}
        <section aria-label="Indicadores do período" className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card shadow-sm lg:col-span-8 2xl:col-span-9">
          <div className={cn("grid grid-cols-2 border-b", perms.viewCosts ? "xl:grid-cols-4" : "xl:grid-cols-3")}>
            <Stat icon={TrendingUp} label="Faturamento" value={m ? <Money cents={m.revenue} /> : "…"} projection={month ? formatCents(proj(month.revenue) ?? 0) : undefined} />
            {perms.viewCosts && <Stat icon={Coins} label="Lucro" value={m?.profit != null ? <Money cents={m.profit} /> : "…"} projection={month?.profit != null ? formatCents(proj(month.profit) ?? 0) : undefined} />}
            <Stat icon={ClipboardList} label="Vendas" value={m ? String(m.count) : "…"} projection={month ? String(proj(month.count) ?? 0) : undefined} />
            <Stat icon={PackageOpen} label="Produtos vendidos" value={m ? String(m.units) : "…"} projection={month ? String(proj(month.units) ?? 0) : undefined} />
          </div>
          <DailyChart storeId={store.id} from={chartFrom} to={toDay}>
            <MiniStat icon={ShoppingBag} label="Ticket médio" value={ticket != null ? formatCents(ticket) : "—"} />
            {perms.viewCosts && <MiniStat icon={HandCoins} label="Lucro médio" value={avgProfit != null ? formatCents(avgProfit) : "—"} />}
            {perms.viewCosts && <MiniStat percent={pct} label="Margem" value={pct != null ? `${pct.toFixed(1).replace(".", ",")}%` : "—"} />}
          </DailyChart>
          <div className="mt-auto space-y-1 border-t px-4 py-3 sm:px-5">
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold" aria-hidden="true" />Projeção do mês pelo ritmo de {today.slice(8, 10).replace(/^0/, "")} dia(s) de vendas.
            </p>
            {historyNote && <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{historyNote}</p>}
          </div>
        </section>

        <section className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card shadow-sm lg:col-span-4 2xl:col-span-3">
          <CardHeader title="Últimas vendas" action={<Link to="/app/vendas" className="text-xs text-muted-foreground hover:text-foreground hover:underline">Ver todas</Link>} />
          <FitBody><LatestSalesList rows={latest.data} loading={latest.isLoading} error={latest.error} /></FitBody>
        </section>

        {/* Linha 2: faturamento por mês, atendimento e calendário com a mesma altura. */}
        <div className="min-w-0 lg:col-span-12 xl:col-span-6"><MonthlyChart storeId={store.id} viewCosts={perms.viewCosts} today={today} /></div>
        <div className="min-w-0 lg:col-span-6 xl:col-span-3">
          {perms.attendChats ? <InboxCard storeId={store.id} /> : <PendingCard checklist={checklist} pending={pending} showChecklist={showChecklist} />}
        </div>
        <div className="min-w-0 lg:col-span-6 xl:col-span-3">
          <CalendarCard storeId={store.id} today={today} selected={period === "custom" && from === to ? from : period === "hoje" ? today : null}
            onPick={(d) => { setPeriod("custom"); setFrom(d); setTo(d); }} />
        </div>
      </div>

      <section className="overflow-hidden rounded-xl border bg-card shadow-sm">
        <CardHeader title="Últimas vendas realizadas" action={<Link to="/app/vendas" className="text-xs text-muted-foreground hover:text-foreground hover:underline">Ver todas</Link>} />
        <div className="p-3 sm:p-4">
          <LatestSalesTable rows={latest.data} loading={latest.isLoading} error={latest.error} showProfit={perms.viewCosts} />
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border bg-card shadow-sm">
        <CardHeader
          title="Posição atual"
          action={perms.viewFinance && (
            <ToggleGroup type="single" value={finView} onValueChange={(v) => v && setFinView(v as "competencia" | "caixa")} variant="outline" size="sm">
              <ToggleGroupItem value="competencia" className="text-xs">Competência</ToggleGroupItem>
              <ToggleGroupItem value="caixa" className="text-xs">Caixa</ToggleGroupItem>
            </ToggleGroup>
          )}
        />
        <div className="grid grid-cols-2 gap-3 p-4 sm:p-5 lg:grid-cols-4">
          {perms.viewCosts && <Kpi label="Capital em estoque" value={data?.capital != null ? formatCents(data.capital) : "…"} highlight note={data?.capitalDevices != null && data.capitalAccessories != null ? `Aparelhos ${formatCents(data.capitalDevices)} · Acessórios ${formatCents(data.capitalAccessories)}` : undefined} />}
          <Kpi label="Aparelhos disponíveis" value={String(data?.available ?? "…")} />
          <Kpi label="Acessórios disponíveis" value={String(data?.accAvailable ?? "…")} note={data ? `${data.accUnits} unidade(s) em estoque` : undefined} />
          {perms.viewFinance && <Kpi label="Resultado líquido gerencial" value={fin ? formatCents(finView === "competencia" ? fin.netComp : fin.netCaixa) : "…"} note={finView === "competencia" ? "Por competência, no período escolhido" : "Fluxo de caixa, no período escolhido"} />}
          {perms.viewFinance && <Kpi label="Saldo disponível" value={fin ? formatCents(fin.saldo) : "…"} />}
          {perms.viewFinance && <Kpi label="A receber / a pagar" value={fin ? `${formatCents(fin.aReceber)} / ${formatCents(fin.aPagar)}` : "…"} />}
          {perms.viewFinance && <Kpi label="Crediário em atraso" value={fin ? formatCents(fin.credAtraso) : "…"} />}
        </div>
        {perms.viewFinance && (
          <p className="flex items-start gap-1.5 border-t px-4 py-3 text-xs text-muted-foreground sm:px-5">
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

      {perms.attendChats && <PendingCard checklist={checklist} pending={pending} showChecklist={showChecklist} />}
    </div>
  );
}

function addDays(iso: string, n: number) {
  return new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Corpo que, no computador, acompanha a altura do painel vizinho e rola por dentro. */
function FitBody({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative min-h-0 flex-1">
      <div className="lg:absolute lg:inset-0 lg:overflow-y-auto">{children}</div>
    </div>
  );
}

function CardHeader({ title, action }: { title: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex min-h-[3.25rem] shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b bg-muted/40 px-4 py-2.5 sm:px-5">
      <h2 className="font-semibold">{title}</h2>
      {action}
    </div>
  );
}

/** Indicador com anel (como na referência): o anel só mostra percentual quando o valor É um percentual. */
function Stat({ icon: Icon, percent, label, value, projection }: { icon?: typeof TrendingUp; percent?: number | null; label: string; value: React.ReactNode; projection?: string | undefined }) {
  const r = 20, c = 2 * Math.PI * r;
  const p = percent == null ? null : Math.max(0, Math.min(100, percent));
  return (
    // No celular o anel fica em cima do número, para o valor usar a largura toda da coluna e nunca quebrar no meio.
    <div className="flex min-w-0 flex-col items-start gap-2 border-border p-3 odd:border-r sm:flex-row sm:items-center sm:gap-3 sm:p-5 xl:border-r xl:last:border-r-0 [&:nth-child(-n+2)]:border-b xl:[&:nth-child(-n+2)]:border-b-0">
      <span className="relative grid h-10 w-10 shrink-0 place-items-center text-gold sm:h-12 sm:w-12">
        <svg viewBox="0 0 48 48" className="absolute inset-0 h-full w-full -rotate-90" aria-hidden="true">
          <circle cx="24" cy="24" r={r} fill="none" stroke="currentColor" strokeWidth="2.5" className={p == null ? "opacity-70" : "opacity-20"} />
          {p != null && <circle cx="24" cy="24" r={r} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeDasharray={`${(p / 100) * c} ${c}`} />}
        </svg>
        {Icon ? <Icon className="h-5 w-5" aria-hidden="true" /> : <span className="text-[11px] font-semibold text-foreground">{p != null ? `${Math.round(p)}%` : "—"}</span>}
      </span>
      <div className="min-w-0 max-w-full">
        <p className="font-display text-[clamp(0.95rem,4.6vw,1.125rem)] font-bold leading-tight tabular-nums sm:text-xl">{value}</p>
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
        {projection !== undefined && <p className="text-[11px] text-muted-foreground">Projeção do mês <b className="whitespace-nowrap font-semibold text-foreground">{projection}</b></p>}
      </div>
    </div>
  );
}

/** Indicador compacto (ticket, lucro médio, margem) no cabeçalho da curva. */
function MiniStat({ icon: Icon, percent, label, value }: { icon?: typeof TrendingUp; percent?: number | null; label: string; value: string }) {
  const r = 9, c = 2 * Math.PI * r;
  const p = percent == null ? null : Math.max(0, Math.min(100, percent));
  return (
    <span className="inline-flex items-center gap-2 rounded-lg border bg-muted/30 px-2.5 py-1.5">
      {Icon ? <Icon className="h-4 w-4 text-gold" aria-hidden="true" /> : (
        <svg viewBox="0 0 24 24" className="h-5 w-5 -rotate-90 text-gold" aria-hidden="true">
          <circle cx="12" cy="12" r={r} fill="none" stroke="currentColor" strokeWidth="3" className="opacity-25" />
          {p != null && <circle cx="12" cy="12" r={r} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeDasharray={`${(p / 100) * c} ${c}`} />}
        </svg>
      )}
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <b className="text-sm font-semibold tabular-nums">{value}</b>
    </span>
  );
}

/** Faturamento por dia em curva (área dourada), com linhas verticais por dia como na referência. */
function DailyChart({ storeId, from, to, children }: { storeId: string; from: string; to: string; children?: React.ReactNode }) {
  const q = useQuery({
    queryKey: ["dashboard-daily", storeId, from, to],
    queryFn: () => loadDaily(storeId, from, to),
    refetchInterval: 60_000, refetchOnWindowFocus: true,
  });
  const rows = q.data ?? [];
  const compact = (v: number) => new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 }).format(v);
  return (
    <div className="px-1 pb-2 pt-4 sm:px-2">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-2 sm:px-3">
        <div>
          <h2 className="text-sm font-semibold">Faturamento por dia</h2>
          <p className="text-xs text-muted-foreground">{from.split("-").reverse().join("/")} a {to.split("-").reverse().join("/")}</p>
        </div>
        {children && <div className="flex flex-wrap gap-2">{children}</div>}
      </div>
      {q.isLoading ? <div className="mx-3 h-[220px] animate-pulse rounded-lg bg-muted/50 sm:h-[260px]" />
      : q.error ? <p role="alert" className="px-4 py-10 text-sm text-destructive">Não foi possível carregar o faturamento por dia.</p>
      : (
        <div className="h-[220px] sm:h-[260px]" role="img" aria-label={`Faturamento por dia: ${rows.map((r) => `${r.day.split("-").reverse().join("/")} ${formatCents(r.cents)}`).join("; ")}`}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={rows.map((r) => ({ ...r, value: r.cents / 100 }))} margin={{ top: 12, right: 8, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id="dailyFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--gold)" stopOpacity={0.45} />
                  <stop offset="100%" stopColor="var(--gold)" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical horizontal={false} stroke="var(--border)" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={16} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
              <YAxis width={44} tickLine={false} axisLine={false} tickFormatter={compact} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
              <Tooltip
                cursor={{ stroke: "var(--gold)", strokeOpacity: 0.4 }}
                content={({ active, payload }) => {
                  const row = active ? (payload?.[0]?.payload as (typeof rows)[number] | undefined) : undefined;
                  if (!row) return null;
                  return (
                    <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                      <p className="mb-1 font-semibold">{row.day.split("-").reverse().join("/")}</p>
                      <p>Faturamento <b>{formatCents(row.cents)}</b></p>
                      <p>Vendas <b>{row.count}</b></p>
                    </div>
                  );
                }}
              />
              <Area type="monotone" dataKey="value" stroke="var(--gold)" strokeWidth={2.5} fill="url(#dailyFill)"
                activeDot={{ r: 5, fill: "var(--card)", stroke: "var(--gold)", strokeWidth: 3 }} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

/** Lista curta das últimas vendas (coluna da direita, como "Your projects" da referência). */
function LatestSalesList({ rows, loading, error }: { rows: LatestSale[] | undefined; loading: boolean; error: unknown }) {
  if (error) return <p role="alert" className="p-4 text-sm text-destructive">Não foi possível carregar as últimas vendas.</p>;
  if (loading) return <p className="p-4 text-sm text-muted-foreground">Carregando…</p>;
  if (!rows?.length) return <p className="p-4 text-sm text-muted-foreground">Nenhuma venda no período.</p>;
  return (
    <ul className="divide-y">
      {rows.slice(0, 10).map((r) => (
        <li key={r.key}>
          <SaleLink row={r} className="flex items-center gap-3 px-4 py-3 hover:bg-muted/40 sm:px-5">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-gold-soft text-xs font-semibold text-gold">{initials(r.client)}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{r.client}</span>
              <span className="block truncate text-xs text-muted-foreground">{r.products}</span>
            </span>
            <span className="shrink-0 text-right">
              <span className="block text-sm font-semibold tabular-nums">{formatCents(r.totalCents)}</span>
              <span className="block text-[11px] text-muted-foreground">{r.dateLabel}</span>
            </span>
          </SaleLink>
        </li>
      ))}
    </ul>
  );
}

function initials(name: string) {
  const parts = name.replace(/[^\p{L}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts.at(-1)![0] : "")).toUpperCase() || "—";
}

/** Últimas conversas do WhatsApp (como a "Inbox" da referência). A RLS decide o que cada um vê. */
function InboxCard({ storeId }: { storeId: string }) {
  const q = useQuery({
    queryKey: ["conversations", storeId, "dashboard"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const r = await supabase.from("conversations").select("id, contact_name, phone, last_message_preview, last_message_at, unread_count")
        .eq("store_id", storeId).eq("channel", "whatsapp").order("last_message_at", { ascending: false, nullsFirst: false }).limit(8);
      if (r.error) throw new Error("Não foi possível carregar as conversas.");
      return r.data ?? [];
    },
  });
  const unread = (q.data ?? []).reduce((a, c) => a + (c.unread_count > 0 ? 1 : 0), 0);
  return (
    <section className="flex h-full flex-col overflow-hidden rounded-xl border bg-card shadow-sm">
      <CardHeader title={<>Atendimento{unread > 0 && <span className="text-gold"> ({unread})</span>}</>} action={<Link to="/app/atendimento" className="text-xs text-muted-foreground hover:text-foreground hover:underline">Abrir</Link>} />
      {q.error ? <p role="alert" className="p-4 text-sm text-destructive">Não foi possível carregar as conversas.</p>
      : q.isLoading ? <p className="p-4 text-sm text-muted-foreground">Carregando…</p>
      : !q.data?.length ? <p className="p-4 text-sm text-muted-foreground">Nenhuma conversa ainda.</p>
      : (
        <FitBody>
        <ul className="divide-y">
          {q.data.map((c) => (
            <li key={c.id}>
              <Link to="/app/atendimento" search={{ conversa: c.id }} className="flex gap-3 px-4 py-3 hover:bg-muted/40">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"><MessageCircle className="h-4 w-4" aria-hidden="true" /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-sm font-medium">{c.contact_name || formatWhatsAppPhone(c.phone)}</span>
                    {c.last_message_at && <span className={cn("shrink-0 text-[11px]", c.unread_count > 0 ? "font-semibold text-gold" : "text-muted-foreground")}>{shortWhen(c.last_message_at)}</span>}
                  </span>
                  <span className="line-clamp-2 text-xs text-muted-foreground">{c.last_message_preview || "—"}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
        </FitBody>
      )}
    </section>
  );
}

function shortWhen(iso: string) {
  const day = new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  return day === todayISO()
    ? new Date(iso).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" })
    : day.slice(8, 10) + "/" + day.slice(5, 7);
}

const MONTHS = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

/** Calendário do mês: dias com venda marcados; tocar num dia mostra os indicadores daquele dia. */
function CalendarCard({ storeId, today, selected, onPick }: { storeId: string; today: string; selected: string | null; onPick: (day: string) => void }) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const last = monthGrid(month).flat().filter((d) => d.inMonth).at(-1)!.day;
  const to = last > today ? today : last;
  const q = useQuery({
    queryKey: ["dashboard-daily", storeId, `${month}-01`, to],
    queryFn: () => loadDaily(storeId, `${month}-01`, to),
    enabled: `${month}-01` <= today,
    refetchInterval: 60_000,
  });
  const withSales = new Set((q.data ?? []).filter((d) => d.count > 0).map((d) => d.day));
  const [y, mm] = month.split("-").map(Number) as [number, number];
  return (
    <section className="flex h-full flex-col overflow-hidden rounded-xl border bg-card shadow-sm">
      <div className="flex min-h-[3.25rem] items-center justify-between border-b bg-muted/40 px-2 py-2">
        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Mês anterior" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft className="h-4 w-4" /></Button>
        <h2 className="font-semibold">{MONTHS[mm - 1]} {y !== Number(today.slice(0, 4)) ? y : ""}</h2>
        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Próximo mês" disabled={month >= today.slice(0, 7)} onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight className="h-4 w-4" /></Button>
      </div>
      <table className="my-auto w-full table-fixed text-center text-xs" aria-label={`Calendário de ${MONTHS[mm - 1]} de ${y}`}>
        <thead>
          <tr className="text-[10px] uppercase text-muted-foreground">{["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"].map((d) => <th key={d} className="py-2 font-medium">{d}</th>)}</tr>
        </thead>
        <tbody>
          {monthGrid(month).map((w) => (
            <tr key={w[0]!.day}>
              {w.map((d) => {
                const future = d.day > today;
                const isToday = d.day === today, isSel = d.day === selected;
                return (
                  <td key={d.day} className="p-0.5">
                    <button
                      type="button"
                      disabled={future || !d.inMonth}
                      onClick={() => onPick(d.day)}
                      aria-label={`${d.day.split("-").reverse().join("/")}${withSales.has(d.day) ? ", com vendas" : ""}`}
                      aria-pressed={isSel}
                      className={cn(
                        "relative mx-auto grid h-8 w-8 place-items-center rounded-full tabular-nums transition-colors",
                        !d.inMonth ? "text-muted-foreground/40" : future ? "text-muted-foreground/60" : "hover:bg-muted",
                        isSel && "bg-gold font-semibold text-gold-foreground hover:bg-gold",
                        isToday && !isSel && "ring-1 ring-gold",
                      )}
                    >
                      {Number(d.day.slice(8, 10))}
                      {d.inMonth && withSales.has(d.day) && !isSel && <span className="absolute bottom-1 h-1 w-1 rounded-full bg-gold" aria-hidden="true" />}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="px-4 pb-3 pt-1 text-[11px] text-muted-foreground">Ponto dourado = dia com venda. Toque num dia para ver os números dele.</p>
    </section>
  );
}

function PendingCard({ checklist, pending, showChecklist }: { checklist: Array<{ done: boolean; label: string; to: "/app/configuracoes" | "/app/estoque/novo" }>; pending: Array<{ text: string; to: "/app/estoque" }>; showChecklist: boolean }) {
  return (
    <section className="flex h-full flex-col overflow-hidden rounded-xl border bg-card shadow-sm">
      <CardHeader title={showChecklist ? "Configure sua loja" : "Pendências"} />
      <div className="p-4 sm:p-5">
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
      </div>
    </section>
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
    <div className="h-full overflow-hidden rounded-xl border bg-card shadow-sm">
      <CardHeader title="Faturamento por mês" action={<span className="text-xs text-muted-foreground">Últimos 6 meses · atual até hoje</span>} />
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
              <Bar dataKey="revenue" name="Faturamento" radius={[4, 4, 0, 0]} maxBarSize={48}>
                {rows.map((r) => <Cell key={r.label} fill={r.partial ? "var(--gold)" : "var(--chart-3)"} />)}
              </Bar>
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
  // "R$" e número juntos: o valor nunca é quebrado no meio.
  return <span className="whitespace-nowrap"><span className="mr-1 text-[0.6em] font-semibold">{neg ? "-R$" : "R$"}</span>{text.replace(/^-?R\$\s?/, "")}</span>;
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
    <div className={`min-w-0 rounded-lg border p-4 ${highlight ? "border-gold/40 bg-gold-soft" : "bg-muted/30"}`}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-display text-xl font-semibold">{value}</p>
      {note && <p className="mt-1 text-[11px] text-muted-foreground">{note}</p>}
    </div>
  );
}

function MainAction({ icon: Icon, label, to, disabled, variant }: { icon: typeof Smartphone; label: string; to: "/app/estoque/novo" | "/app/vendas/nova"; disabled?: boolean; variant: "brand" | "brand-outline" }) {
  const cls = "h-11 min-w-0 justify-start gap-2.5 whitespace-normal rounded-xl px-4 text-left text-sm sm:min-w-[12rem] lg:h-9 lg:min-w-0 lg:rounded-lg lg:px-3.5 [&_svg]:size-5 lg:[&_svg]:size-4";
  if (disabled) return <Button variant={variant} className={cls} disabled title="Sem permissão para esta ação"><Icon aria-hidden="true" />{label}</Button>;
  return <Button asChild variant={variant} className={cls}><Link to={to}><Icon aria-hidden="true" />{label}</Link></Button>;
}
