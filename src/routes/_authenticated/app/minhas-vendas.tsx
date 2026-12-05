import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatCents, toCents } from "@/lib/money";
import { formatDate, todayISO } from "@/lib/format";
import { useTeam } from "@/components/app/AttendanceLead";
import { PERIOD_LABEL, dailySeries, periodRange, shortDescription, summary, type PeriodKey, type SellerSalesResult } from "@/lib/seller-dashboard";

export const Route = createFileRoute("/_authenticated/app/minhas-vendas")({ component: MinhasVendas });

// Dashboard do vendedor: quanto ele vendeu (PDV do Gestão + histórico do Mercado Phone com o nome dele).
// Os números vêm de seller_sales no banco, que só devolve as vendas da própria pessoa — a gestão pode
// escolher outro membro. Nunca mostra custo, lucro ou caixa.
function MinhasVendas() {
  const { store, userId, perms } = useStore();
  const { data: team } = useTeam();
  const [period, setPeriod] = useState<PeriodKey>("mes");
  const [who, setWho] = useState<string>(userId);
  const range = periodRange(period, todayISO());
  const { data, isLoading, error } = useQuery({
    queryKey: ["seller-sales", store.id, who, range.from, range.to],
    queryFn: async () => {
      const r = await (supabase.rpc as unknown as (fn: string, a: Record<string, unknown>) => Promise<{ data: SellerSalesResult | null; error: { message: string } | null }>)(
        "seller_sales", { _store: store.id, _from: range.from, _to: range.to, _user: who === userId ? null : who });
      if (r.error) throw new Error(r.error.message);
      return r.data!;
    },
  });
  const s = data ? summary(data) : null;
  const rows = data ? dailySeries(data, range.from, range.to) : [];
  const mine = who === userId;
  const compact = (v: number) => new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 }).format(v);

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={mine ? "Minhas vendas" : "Vendas do vendedor"} subtitle="Vendas do PDV do Gestão e do Mercado Phone. Sem custo, lucro ou caixa." />
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1" role="group" aria-label="Período">
          {(Object.keys(PERIOD_LABEL) as PeriodKey[]).map((k) => (
            <Button key={k} size="sm" variant={period === k ? "default" : "outline"} aria-pressed={period === k} onClick={() => setPeriod(k)}>{PERIOD_LABEL[k]}</Button>
          ))}
        </div>
        {perms.manageTeam && (
          <Select value={who} onValueChange={setWho}>
            <SelectTrigger className="h-9 w-64" aria-label="Vendedor"><SelectValue /></SelectTrigger>
            <SelectContent>
              {(team ?? []).filter((m) => !m.deactivated_at || m.user_id === who).map((m) => <SelectItem key={m.user_id} value={m.user_id}>{m.user_id === userId ? `${m.email ?? "Você"} (você)` : m.email ?? "Membro"}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <span className="text-xs text-muted-foreground">{formatDate(`${range.from}T12:00:00`)} a {formatDate(`${range.to}T12:00:00`)}</span>
      </div>

      {error && <p className="rounded-lg border p-3 text-sm text-destructive">{(error as Error).message}</p>}
      {data && !data.mp_seller_name && (
        <p className="rounded-lg border border-gold/40 bg-gold-soft p-3 text-sm">
          {mine ? "Suas vendas do Mercado Phone ainda não aparecem: peça ao proprietário para ligar seu nome do Mercado Phone em Configurações → Equipe." : "Este membro ainda não está ligado a um nome do Mercado Phone (Configurações → Equipe): só aparecem as vendas do PDV do Gestão."}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Faturamento" value={s ? formatCents(s.revenueCents) : "—"} highlight />
        <Kpi label="Vendas" value={s ? String(s.count) : "—"} />
        <Kpi label="Ticket médio" value={s ? formatCents(s.ticketCents) : "—"} />
        <Kpi label="Itens vendidos" value={s ? String(s.items) : "—"} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Kpi label="Leads assumidos no Atendimento" value={data ? String(data.leads_claimed) : "—"} />
        <Kpi label="Negociações concluídas no CRM" value={data ? String(data.deals_won) : "—"} />
      </div>

      <div className="rounded-xl border bg-card shadow-sm">
        <div className="border-b px-4 py-3 text-sm font-semibold sm:px-5">Faturamento por dia</div>
        <div className="px-2 pb-2 pt-4 sm:px-4">
          {isLoading ? <div className="h-[220px] animate-pulse rounded-lg bg-muted/50" /> : (
            <div className="h-[220px]" role="img" aria-label={`Faturamento por dia: ${rows.filter((r) => r.count).map((r) => `${r.label} ${formatCents(Math.round(r.revenue * 100))}`).join("; ") || "sem vendas"}`}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap="20%">
                  <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="0" />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} minTickGap={8} />
                  <YAxis width={44} tickLine={false} axisLine={false} tickFormatter={compact} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.6 }} content={({ active, payload }) => {
                    const row = active ? (payload?.[0]?.payload as (typeof rows)[number] | undefined) : undefined;
                    if (!row) return null;
                    return <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md"><p className="mb-1 font-semibold">{row.label}</p><p>Faturamento <b>{formatCents(Math.round(row.revenue * 100))}</b></p><p>Vendas <b>{row.count}</b></p></div>;
                  }} />
                  <Bar dataKey="revenue" name="Faturamento" fill="var(--gold)" radius={[4, 4, 0, 0]} maxBarSize={48} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      <div className="rounded-xl border bg-card">
        <div className="border-b px-4 py-3 text-sm font-semibold sm:px-5">Vendas do período</div>
        <ul className="divide-y">
          {data?.sales.map((v) => (
            <li key={`${v.origin}-${v.id}`} className="flex flex-wrap items-start justify-between gap-2 p-3 text-sm sm:px-5">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{v.client || "Cliente não informado"}</p>
                <p className="text-xs text-muted-foreground">{shortDescription(v.description)}</p>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  {formatDate(`${v.day}T12:00:00`)} · Nº {v.number ?? "—"}
                  <Badge variant="outline" className="text-[10px]">{v.origin === "gestao" ? "Gestão" : "Mercado Phone"}</Badge>
                  {!perms.attendanceOnly && (v.origin === "gestao"
                    ? <Link to="/app/vendas/$id" params={{ id: v.id }} className="underline">Ver venda</Link>
                    : <Link to="/app/vendas/historico/$id" params={{ id: v.id }} className="underline">Ver venda</Link>)}
                </p>
              </div>
              <span className="font-semibold">{formatCents(toCents(v.total))}</span>
            </li>
          ))}
          {data && !data.sales.length && <li className="p-4 text-sm text-muted-foreground">Nenhuma venda neste período.</li>}
        </ul>
      </div>
    </div>
  );
}

function Kpi({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className={`rounded-xl border p-4 ${highlight ? "border-gold/40 bg-gold-soft" : "bg-card"}`}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-display text-xl font-semibold">{value}</p>
    </div>
  );
}
