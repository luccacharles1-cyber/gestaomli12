import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { centsToInput, formatCents, toCents } from "@/lib/money";
import { MAX_INSTALLMENTS, contractPayments, formatPct, parseDecimal, payback, simulatePayback, type PaybackResult } from "@/lib/mdm-payback";
import { day, type Registry } from "./shared";
import { Empty, Panel } from "./sections";

type Saved = { down: string; rate: string; count: string; recover: string };
const DEFAULTS: Saved = { down: "20", rate: "3", count: "12", recover: "4" };
const KEY = "mli-mdm-calculadora";

function load(): Saved {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    const s = { ...DEFAULTS };
    for (const k of Object.keys(DEFAULTS) as Array<keyof Saved>) if (typeof v[k] === "string") s[k] = v[k] as string;
    return s;
  } catch {
    return DEFAULTS;
  }
}

/** Calculadora de payback. Só simula neste navegador: nada é gravado em vendas, contratos ou financeiro. */
export function PaybackCalculator({ storeId, reg, canCosts }: { storeId: string; reg: Registry | undefined; canCosts: boolean }) {
  const [mode, setMode] = useState<"simular" | "venda">("simular");
  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-2xl font-semibold">Calculadora de payback</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">Descubra por quanto vender para a entrada e as primeiras parcelas pagarem o custo do aparelho, e quanto a loja lucra.</p>
      </div>
      <div className="grid max-w-md grid-cols-2 gap-2" role="group" aria-label="Tipo de cálculo">
        {([["simular", "Simular na mão"], ["venda", "Uma venda já feita"]] as const).map(([k, label]) => (
          <Button key={k} variant={mode === k ? "default" : "outline"} aria-pressed={mode === k}
            className={cn(mode === k && "bg-gold text-gold-foreground hover:bg-gold/90")} onClick={() => setMode(k)}>{label}</Button>
        ))}
      </div>
      {mode === "simular" ? <Simulator /> : <ExistingSale storeId={storeId} reg={reg} canCosts={canCosts} />}
      <p className="text-xs text-muted-foreground">Atenção: a conta não inclui inadimplência, taxas de pagamento nem impostos. Se parte dos clientes atrasa ou não paga, considere isso nos juros.</p>
    </div>
  );
}

const Layout = ({ form, children }: { form: ReactNode; children: ReactNode }) => (
  <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">{form}<div className="min-w-0">{children}</div></div>
);

function CostInput({ cents, onChange }: { cents: number | null; onChange: (c: number | null) => void }) {
  return (
    <div className="space-y-1">
      <Label htmlFor="calc-cost">Custo do aparelho</Label>
      <Input id="calc-cost" inputMode="numeric" autoComplete="off" className="tabular-nums" placeholder="R$ 0,00" value={cents ? `R$ ${centsToInput(cents)}` : ""}
        onChange={(e) => onChange(Number(e.target.value.replace(/\D/g, "").slice(0, 9)) || null)} />
    </div>
  );
}

function Simulator() {
  const [cost, setCost] = useState<number | null>(null);
  const [f, setF] = useState<Saved>(load);
  const set = (k: keyof Saved, v: string) => {
    const next = { ...f, [k]: v };
    setF(next);
    try { window.localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* navegador sem armazenamento: só não lembra */ }
  };
  const rate = parseDecimal(f.rate);
  const r = simulatePayback({ costCents: cost, downPct: parseDecimal(f.down), ratePct: rate, installments: parseDecimal(f.count), recoverIn: parseDecimal(f.recover) });
  const fields: Array<{ k: keyof Saved; label: string; unit?: string; help?: string }> = [
    { k: "down", label: "Entrada", unit: "%" },
    { k: "rate", label: "Juros ao mês", unit: "%", help: "Sobre o valor financiado" },
    { k: "count", label: "Quantidade de parcelas", help: `De 1 a ${MAX_INSTALLMENTS}` },
    { k: "recover", label: "Recuperar o custo em", unit: "parcelas", help: "0 = já na entrada" },
  ];
  return (
    <Layout form={
      <Panel title="Dados da conta">
        <div className="space-y-4 p-4">
          <CostInput cents={cost} onChange={setCost} />
          {fields.map(({ k, label, unit, help }) => (
            <div key={k} className="space-y-1">
              <Label htmlFor={`calc-${k}`}>{label}</Label>
              <div className="relative">
                <Input id={`calc-${k}`} inputMode="decimal" autoComplete="off" className={cn("tabular-nums", unit && (unit === "%" ? "pr-9" : "pr-20"))} value={f[k]} onChange={(e) => set(k, e.target.value)} />
                {unit && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">{unit}</span>}
              </div>
              {help && <p className="text-xs text-muted-foreground">{help}</p>}
            </div>
          ))}
          <p className="text-xs text-muted-foreground">Estes valores ficam guardados neste navegador, menos o custo, que muda a cada aparelho.</p>
        </div>
      </Panel>
    }>
      {"error" in r ? <Missing text={r.error} /> : (
        <Result r={r.result} financed={r.financedCents} suggested>
          <p>Conta: parcela = valor financiado × (1/{r.result.installments} + {formatPct(rate ?? 0)}), com juros simples. Entrada e parcelas são arredondadas para cima no centavo.</p>
          <p>Para lançar no Gestão: registre a venda por {formatCents(r.result.totalCents)}, com entrada de {formatCents(r.result.downCents)} e o restante no crediário em {r.result.installments}x. Os juros já estão nesse valor.</p>
        </Result>
      )}
    </Layout>
  );
}

function ExistingSale({ storeId, reg, canCosts }: { storeId: string; reg: Registry | undefined; canCosts: boolean }) {
  const [id, setId] = useState("");
  const [typed, setTyped] = useState<{ id: string; cents: number | null } | null>(null);
  const phones = new Map((reg?.phones ?? []).map((p) => [p.id, p]));
  const list = (reg?.contracts ?? []).flatMap((c) => { const pay = contractPayments(c); return pay ? [{ c, pay }] : []; });
  const sel = list.find((x) => x.c.id === id);
  const deviceId = sel ? phones.get(sel.c.phone_id)?.device_id ?? null : null;
  const cost = useQuery({
    queryKey: ["mdm-calc-cost", storeId, deviceId],
    enabled: canCosts && !!deviceId,
    queryFn: async () => {
      const { data, error } = await supabase.from("device_costs").select("total_cost").eq("store_id", storeId).eq("device_id", deviceId!).maybeSingle();
      if (error) throw new Error(error.message);
      return data?.total_cost ?? null;
    },
  });
  const stock = cost.data != null ? toCents(cost.data) : null;
  const cents = typed && typed.id === id ? typed.cents : stock;
  return (
    <Layout form={
      <Panel title="Venda">
        <div className="space-y-4 p-4">
          <div className="space-y-1">
            <Label htmlFor="calc-sale">Escolha a venda</Label>
            <select id="calc-sale" className="h-9 w-full rounded-md border bg-background px-3 text-sm" value={id} disabled={!list.length} onChange={(e) => setId(e.target.value)}>
              <option value="">{!reg ? "Carregando…" : list.length ? "Escolha…" : "Nenhuma venda parcelada ainda"}</option>
              {list.map(({ c }) => <option key={c.id} value={c.id}>{reg?.clientName.get(c.client_id) ?? "Cliente"} · {phones.get(c.phone_id)?.model ?? "iPhone"} · {day(c.delivered_on ?? c.created_at)}</option>)}
            </select>
            <p className="text-xs text-muted-foreground">Contratos do MDM com parcelas combinadas. Locações ficam fora.</p>
          </div>
          {sel && (
            <>
              <CostInput cents={cents} onChange={(v) => setTyped({ id, cents: v })} />
              <p className="text-xs text-muted-foreground">
                {cost.isFetching ? "Buscando o custo no estoque…" : stock != null ? "Custo que está no estoque. Mudar aqui não altera o estoque." : cost.error ? "Não foi possível buscar o custo. Digite o valor." : "Custo não encontrado no estoque para você. Digite o valor."}
              </p>
            </>
          )}
        </div>
      </Panel>
    }>
      {!sel ? <div className="rounded-lg border border-dashed"><Empty title="O lucro da venda aparece aqui." /></div>
        : !cents ? <Missing text="Informe o custo do aparelho." />
        : <Result r={payback(cents, sel.pay.downCents, sel.pay.parts)} financed={null}><p>Usa os valores combinados no contrato, não os pagamentos já recebidos.</p></Result>}
    </Layout>
  );
}

function Missing({ text }: { text: string }) {
  return (
    <div className="flex gap-3 rounded-lg border border-gold/40 bg-gold-soft/20 p-4 text-sm" role="status">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-gold" />
      <div><p className="font-medium">Falta um dado</p><p className="text-muted-foreground">{text}</p></div>
    </div>
  );
}

function Result({ r, financed, suggested, children }: { r: PaybackResult; financed: number | null; suggested?: boolean; children: ReactNode }) {
  const loss = r.profitCents < 0;
  const good = loss ? "text-destructive" : "text-emerald-600 dark:text-emerald-400";
  const at = r.recoveredAt;
  const costShare = Math.min(100, 100 - r.marginPct);
  const cells: Array<[string, string]> = [
    ["Entrada", formatCents(r.downCents)],
    ...(financed != null ? [["Valor financiado", formatCents(financed)] as [string, string]] : []),
    ["Parcelas", `${r.installments} x ${formatCents(r.installmentCents)}`],
    [loss ? "Prejuízo" : "Lucro final", formatCents(Math.abs(r.profitCents))],
    ["Lucro sobre o custo", formatPct(r.markupPct)],
    ["Margem sobre o total", formatPct(r.marginPct)],
  ];
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-gold/50 bg-card p-4">
          <p className="text-xs text-muted-foreground">{suggested ? "Preço de venda sugerido" : "Total da venda"}</p>
          <p className="mt-1 font-display text-3xl font-semibold tabular-nums text-gold">{formatCents(r.totalCents)}</p>
          <p className="mt-1 text-xs text-muted-foreground">O cliente paga {formatCents(r.downCents)} de entrada + {r.installments} x {formatCents(r.installmentCents)}</p>
        </div>
        <div className="rounded-lg border bg-card p-4">
          <p className="text-xs text-muted-foreground">{loss ? "Prejuízo na venda" : "Lucro por venda"}</p>
          <p className={cn("mt-1 font-display text-3xl font-semibold tabular-nums", good)}>{loss ? "" : "+"}{formatPct(r.markupPct)}</p>
          <p className="mt-1 text-xs text-muted-foreground">{formatCents(Math.abs(r.profitCents))} sobre o custo de {formatCents(r.costCents)}</p>
        </div>
      </div>
      <Panel>
        <div className="space-y-4 p-4">
          <div>
            <p className="font-display text-lg font-semibold">{at == null ? "A venda não paga o custo do aparelho" : at === 0 ? "Você recupera o custo já na entrada" : `Você recupera o custo na ${at}ª parcela`}</p>
            <p className="text-sm text-muted-foreground">{at == null ? `Faltam ${formatCents(-r.profitCents)} mesmo com todas as parcelas pagas.` : at === 0 ? "Todas as parcelas são lucro." : `Cerca de ${at} ${at === 1 ? "mês" : "meses"} depois da venda.${at < r.installments ? " Daí em diante é lucro." : ""}`}</p>
          </div>
          {!loss && (
            <div>
              <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
                <div className="bg-muted-foreground/50" style={{ width: `${costShare}%` }} /><div className="flex-1 bg-emerald-500" />
              </div>
              <div className="mt-2 flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-muted-foreground/50" />Custo: {formatCents(r.costCents)} ({formatPct(costShare)})</span>
                <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-500" />Lucro: {formatCents(r.profitCents)} ({formatPct(r.marginPct)})</span>
              </div>
            </div>
          )}
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t pt-4 text-sm sm:grid-cols-3">
            {cells.map(([l, v]) => <div key={l}><dt className="text-xs text-muted-foreground">{l}</dt><dd className="mt-0.5 font-medium tabular-nums">{v}</dd></div>)}
          </dl>
          <div className="space-y-1.5 border-t pt-4 text-xs text-muted-foreground">{children}</div>
        </div>
      </Panel>
      <Panel title="Pagamento a pagamento">
        <div className="overflow-x-auto">
          <table className="w-full whitespace-nowrap text-sm">
            <thead className="text-left text-xs text-muted-foreground"><tr className="border-b">
              <th className="px-4 py-2.5 font-medium">Pagamento</th><th className="px-4 py-2.5 text-right font-medium">Valor</th><th className="px-4 py-2.5 text-right font-medium">Acumulado</th><th className="px-4 py-2.5 font-medium">Situação</th>
            </tr></thead>
            <tbody className="divide-y">
              {r.rows.map((x, i) => (
                <tr key={x.label} className={cn(i === at && "bg-emerald-500/10")}>
                  <td className="px-4 py-2.5">{x.label}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{formatCents(x.cents)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{formatCents(x.accumulated)}</td>
                  <td className={cn("px-4 py-2.5", x.missing ? "text-muted-foreground" : "text-emerald-600 dark:text-emerald-400")}>{x.missing ? `Falta ${formatCents(x.missing)}` : "Custo recuperado"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
