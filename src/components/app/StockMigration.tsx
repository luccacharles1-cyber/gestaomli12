import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { ArrowRightLeft, CheckCircle2 } from "lucide-react";
import { useStore } from "@/lib/store-context";
import {
  stockMigrationApply,
  stockMigrationApprove,
  stockMigrationConclude,
  stockMigrationPreview,
  stockMigrationSetStockQuery,
  stockMigrationState,
  type MigrationBatch,
  type MigrationResult,
} from "@/lib/stock-migration.functions";
import {
  REFERENCE_01_12_2026,
  type AccessoryLine,
  type PlanLine,
  type SourceDiff,
} from "@/lib/stock-migration";
import { formatBRL } from "@/lib/money";
import { formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

type Decisions = MigrationBatch["decisions"];
const n = (v: number) => v.toLocaleString("pt-BR");
const ACTION_LABEL: Record<PlanLine["action"], string> = {
  criar: "Novo",
  conciliar: "Já cadastrado",
  existente: "Já existe",
  revisao: "Revisão",
};
const STATUS_LABEL: Record<string, string> = {
  importado: "Importado",
  conciliado: "Já conciliado",
  ajustado: "Saldo ajustado",
  mantido: "Mantido",
  pendente: "Pendente",
};

function Tile({ label, value, hint }: { label: string; value: string; hint?: string | undefined }) {
  return (
    <div className="rounded-xl border bg-card p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-display text-lg font-semibold">{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function LineRow({ l, children }: { l: PlanLine; children?: React.ReactNode }) {
  const d = l.data;
  const ident =
    l.kind === "aparelho"
      ? (l.data.imei1 ?? l.data.serial_number ?? "—")
      : (l.data.sku ?? "sem código");
  return (
    <tr className="border-b align-top last:border-0">
      <td className="p-2">
        <p className="font-medium">
          {l.kind === "aparelho"
            ? [l.data.model, l.data.storage, l.data.color].filter(Boolean).join(" · ")
            : l.data.name}
        </p>
        <p className="text-xs text-muted-foreground">{l.label}</p>
        {l.kind === "acessorio" && l.groupedFrom.length > 1 && (
          <p className="text-xs text-muted-foreground">
            Agrupa: {l.groupedFrom.map((g) => `#${g.id ?? "?"} (${g.quantity})`).join(" + ")} ={" "}
            {l.units}
          </p>
        )}
        {l.kind === "acessorio" &&
          l.warnings.map((w) => (
            <p key={w} className="text-xs text-warning-foreground">
              {w}
            </p>
          ))}
        {l.reason && <p className="text-xs text-destructive">{l.reason}</p>}
      </td>
      <td className="p-2 font-mono text-xs">{ident}</td>
      <td className="p-2 text-right">{n(l.units)}</td>
      <td className="p-2 text-right">
        {d.sale_price != null ? (
          formatBRL(d.sale_price)
        ) : (
          <Badge variant="outline">Preço pendente</Badge>
        )}
      </td>
      <td className="p-2 text-right text-muted-foreground">
        {d.cost != null ? formatBRL(d.cost) : "—"}
      </td>
      <td className="p-2">
        {children ?? <Badge variant="secondary">{ACTION_LABEL[l.action]}</Badge>}
      </td>
    </tr>
  );
}

function LinesTable({
  lines,
  render,
}: {
  lines: PlanLine[];
  render?: (l: PlanLine) => React.ReactNode;
}) {
  if (!lines.length)
    return <p className="py-6 text-center text-sm text-muted-foreground">Nenhum item.</p>;
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-xs text-muted-foreground">
            <th className="p-2">Item</th>
            <th className="p-2">IMEI / série / código</th>
            <th className="p-2 text-right">Qtd</th>
            <th className="p-2 text-right">Preço de venda</th>
            <th className="p-2 text-right">Custo</th>
            <th className="p-2">Ação</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <LineRow key={l.key} l={l}>
              {render?.(l)}
            </LineRow>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Report({ result }: { result: MigrationResult }) {
  const t = result.totais;
  const pending = result.lines.filter((l) => l.status === "pendente");
  const priceless = result.lines.filter(
    (l) => l.priceMissing && l.status !== "pendente" && l.status !== "mantido",
  );
  const closes = t.origem === t.importadas + t.conciliadas + t.mantidas + t.pendentes;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-6">
        <Tile label="Unidades na origem" value={n(t.origem)} />
        <Tile label="Importadas" value={n(t.importadas)} />
        <Tile label="Já conciliadas" value={n(t.conciliadas)} />
        <Tile label="Saldo local mantido" value={n(t.mantidas)} />
        <Tile label="Pendentes" value={n(t.pendentes)} />
        <Tile label="Itens com preço pendente" value={n(t.precoPendente)} />
      </div>
      <p className={`text-sm ${closes ? "text-success" : "text-destructive"}`}>
        {closes ? "A conta fecha: " : "A conta não fecha: "}
        {n(t.importadas)} importadas + {n(t.conciliadas)} conciliadas + {n(t.mantidas)} mantidas +{" "}
        {n(t.pendentes)} pendentes = {n(t.importadas + t.conciliadas + t.mantidas + t.pendentes)} de{" "}
        {n(t.origem)} unidades na origem.
      </p>
      {!!pending.length && (
        <div>
          <h4 className="mb-1 text-sm font-semibold">Pendentes ({pending.length})</h4>
          <ul className="space-y-1 text-sm">
            {pending.map((l) => (
              <li key={l.key}>
                {l.label} · {n(l.units)} un. —{" "}
                <span className="text-muted-foreground">{l.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!!priceless.length && (
        <p className="text-sm text-muted-foreground">
          {priceless.length} item(ns) entraram com <strong>Preço pendente</strong>. Aparelhos podem
          ser vendidos informando o preço no PDV; acessórios só aparecem para venda depois que o
          preço for definido em Estoque › Acessórios.
        </p>
      )}
    </div>
  );
}

/** Estoque › Mercado Phone › Migrar estoque para o Gestão MLI (só o proprietário da loja vinculada). */
export function StockMigration() {
  const { store } = useStore();
  const qc = useQueryClient();
  const stateFn = useServerFn(stockMigrationState);
  const previewFn = useServerFn(stockMigrationPreview);
  const approveFn = useServerFn(stockMigrationApprove);
  const applyFn = useServerFn(stockMigrationApply);
  const concludeFn = useServerFn(stockMigrationConclude);
  const queryFn = useServerFn(stockMigrationSetStockQuery);
  const key = ["stock-migration", store.id];
  const { data: state } = useQuery({
    queryKey: key,
    queryFn: () => stateFn({ data: { storeId: store.id } }),
    refetchOnWindowFocus: false,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<Decisions>({});
  const [paused, setPaused] = useState(false);
  const [checked, setChecked] = useState(false);
  const [confirmApply, setConfirmApply] = useState(false);
  const [diff, setDiff] = useState<SourceDiff | null>(null);

  const batch = state?.batches[0];
  useEffect(() => setDecisions(batch?.decisions ?? {}), [batch?.id, batch?.decisions]);
  const lines = useMemo(() => batch?.plan.lines ?? [], [batch?.plan.lines]);
  const groups = useMemo(
    () => ({
      aparelhos: lines.filter((l) => l.kind === "aparelho" && l.action !== "revisao"),
      acessorios: lines.filter((l) => l.kind === "acessorio" && l.action === "criar"),
      existentes: lines.filter((l) => l.action === "existente" || l.action === "conciliar"),
      revisao: lines.filter((l) => l.action === "revisao"),
      semPreco: lines.filter((l) => l.action !== "revisao" && l.data.sale_price == null),
    }),
    [lines],
  );

  if (!state) return null;
  if (!state.isOwner) {
    return state.migratedBatchId ? (
      <p className="rounded-xl border bg-card p-3 text-sm text-muted-foreground">
        O estoque desta loja foi migrado do Mercado Phone. O Gestão MLI é a fonte oficial do
        estoque.
      </p>
    ) : null;
  }

  async function run<T>(label: string, fn: () => Promise<T>, ok?: string) {
    setBusy(label);
    try {
      const r = await fn();
      if (ok) toast.success(ok);
      await qc.invalidateQueries({ queryKey: key });
      return r;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Não foi possível concluir.");
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  const preview = () =>
    run(
      "preview",
      async () => {
        setDiff(null);
        setPaused(false);
        return previewFn({ data: { storeId: store.id, clientToken: crypto.randomUUID() } });
      },
      "Prévia gerada. Nada foi gravado no estoque.",
    );
  const approve = () =>
    batch &&
    run(
      "approve",
      () => approveFn({ data: { storeId: store.id, batchId: batch.id, decisions } }),
      "Prévia aprovada.",
    );
  const apply = () =>
    batch &&
    run(
      "apply",
      async () => {
        const r = await applyFn({ data: { storeId: store.id, batchId: batch.id, paused: true } });
        if (r.changed) {
          setDiff(r.diff);
          throw new Error(
            "O estoque do Mercado Phone mudou desde a prévia aprovada. Veja as diferenças e gere uma nova prévia.",
          );
        }
        await qc.invalidateQueries({ queryKey: ["devices"] });
        await qc.invalidateQueries({ queryKey: ["accessories", store.id] });
        return r;
      },
      "Virada aplicada. Confira o relatório.",
    );
  const setDecision = (k: string, v: Decisions[string]) =>
    setDecisions((prev) => ({ ...prev, [k]: { ...prev[k], ...v } }));
  const s = batch?.summary;
  const ref = REFERENCE_01_12_2026;
  const status = batch?.status;
  const decidedAll = groups.existentes
    .filter((l) => l.action === "existente")
    .every((l) => decisions[l.key]?.choice);

  return (
    <section className="space-y-4 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h3 className="flex items-center gap-2 font-semibold">
            <ArrowRightLeft className="h-4 w-4" />
            Migrar estoque para o Gestão MLI
          </h3>
          <p className="text-sm text-muted-foreground">
            Traz o estoque do Mercado Phone para Aparelhos e Acessórios. A prévia não grava nada; a
            virada só acontece depois da sua aprovação, com uma nova leitura igual à aprovada.
          </p>
        </div>
        {status !== "aplicada" && status !== "concluida" && (
          <Button
            size="sm"
            variant={batch ? "outline" : "default"}
            disabled={!!busy || !state.linked}
            onClick={() => void preview()}
          >
            {busy === "preview"
              ? "Consultando todas as páginas…"
              : batch
                ? "Gerar nova prévia"
                : "Gerar prévia"}
          </Button>
        )}
      </div>
      {!state.linked && status !== "aplicada" && status !== "concluida" && (
        <p className="text-sm text-muted-foreground">
          A integração com o Mercado Phone não está ligada a esta loja no servidor.
        </p>
      )}

      {batch && s && (status === "previa" || status === "aprovada") && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <Tile
              label="Loja"
              value={store.name}
              hint={`Consulta em ${formatDateTime(batch.fetched_at)}`}
            />
            <Tile
              label="Produtos com estoque"
              value={n(s.produtos)}
              hint={`Referência 01/12: ${n(ref.produtos)}`}
            />
            <Tile
              label="Unidades"
              value={n(s.unidades)}
              hint={`Referência 01/12: ${n(ref.unidades)}`}
            />
            <Tile
              label="Sem preço de venda"
              value={n(s.semPreco)}
              hint={`Referência 01/12: ${n(ref.semPreco)}`}
            />
            <Tile
              label="Itens novos"
              value={n(s.novosItens)}
              hint={`${n(s.novasUnidades)} unidade(s)`}
            />
            <Tile label="Cadastros já existentes" value={n(s.existentes)} />
            <Tile label="Conflitos / revisão" value={n(s.conflitos)} />
            <Tile
              label="Aparelhos · Acessórios"
              value={`${n(s.aparelhos.unidades)} · ${n(s.acessorios.unidades)}`}
              hint="unidades"
            />
          </div>
          <p className="text-xs text-muted-foreground">
            A consulta do dia da migração é que define os números do lote; a referência de
            01/12/2026 serve só para conferência.
          </p>

          <Tabs defaultValue="aparelhos">
            <TabsList className="flex h-auto flex-wrap justify-start">
              <TabsTrigger value="aparelhos">Aparelhos ({groups.aparelhos.length})</TabsTrigger>
              <TabsTrigger value="acessorios">
                Acessórios novos ({groups.acessorios.length})
              </TabsTrigger>
              <TabsTrigger value="existentes">
                Já existentes ({groups.existentes.length})
              </TabsTrigger>
              <TabsTrigger value="revisao">Revisão ({groups.revisao.length})</TabsTrigger>
              <TabsTrigger value="sem-preco">Sem preço ({groups.semPreco.length})</TabsTrigger>
            </TabsList>
            <TabsContent value="aparelhos">
              <LinesTable lines={groups.aparelhos} />
            </TabsContent>
            <TabsContent value="acessorios">
              <LinesTable lines={groups.acessorios} />
            </TabsContent>
            <TabsContent value="existentes">
              <p className="mb-2 text-xs text-muted-foreground">
                Confirme se o saldo do Gestão MLI e o do Mercado Phone são as mesmas unidades.
                "Mesmas unidades" ajusta o saldo para o do Mercado Phone; "Manter" não mexe no
                Gestão MLI. Vendas e movimentações já registradas são preservadas.
              </p>
              <LinesTable
                lines={groups.existentes}
                render={(l) =>
                  l.action === "conciliar" ? (
                    <span className="text-xs">
                      Aparelho já cadastrado ({l.localLabel}); será só vinculado.
                    </span>
                  ) : (
                    <div className="space-y-1 text-xs">
                      <p>
                        Gestão MLI: <strong>{n((l as AccessoryLine).localQty ?? 0)}</strong> ·
                        Mercado Phone: <strong>{n(l.units)}</strong>
                      </p>
                      <Select
                        value={decisions[l.key]?.choice ?? ""}
                        onValueChange={(v) =>
                          setDecision(l.key, { choice: v as "mesmas" | "manter" })
                        }
                        disabled={status !== "previa" && status !== "aprovada"}
                      >
                        <SelectTrigger className="h-8 w-48">
                          <SelectValue placeholder="Escolha" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="mesmas">Mesmas unidades: usar {n(l.units)}</SelectItem>
                          <SelectItem value="manter">
                            Manter {n((l as AccessoryLine).localQty ?? 0)} do Gestão
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )
                }
              />
            </TabsContent>
            <TabsContent value="revisao">
              <p className="mb-2 text-xs text-muted-foreground">
                Estas linhas não entram na virada. Resolva no Mercado Phone ou cadastre manualmente
                e gere uma nova prévia.
              </p>
              <LinesTable lines={groups.revisao} />
            </TabsContent>
            <TabsContent value="sem-preco">
              <p className="mb-2 text-xs text-muted-foreground">
                A API não informou o preço de venda. Preencha agora ou depois da migração; sem
                preço, o item entra como "Preço pendente" (nunca R$ 0,00 nem o custo). Cadastros que
                já têm preço no Gestão MLI mantêm o preço local.
              </p>
              <LinesTable
                lines={groups.semPreco}
                render={(l) =>
                  (l.action === "existente" || l.action === "conciliar") &&
                  (l as AccessoryLine).localPrice != null ? (
                    <span className="text-xs">
                      Mantém {formatBRL((l as AccessoryLine).localPrice ?? 0)} do Gestão
                    </span>
                  ) : (
                    <Input
                      className="h-8 w-28"
                      inputMode="decimal"
                      placeholder="Preço R$"
                      value={decisions[l.key]?.price?.replace(".", ",") ?? ""}
                      onChange={(e) => {
                        const v = e.target.value.replace(/[^\d,]/g, "").replace(",", ".");
                        setDecision(l.key, /^\d{1,10}(\.\d{0,2})?$/.test(v) ? { price: v } : {});
                      }}
                    />
                  )
                }
              />
            </TabsContent>
          </Tabs>

          <div className="flex flex-wrap items-center gap-3 border-t pt-3">
            <Button disabled={!!busy} onClick={() => void approve()}>
              {busy === "approve"
                ? "Aprovando…"
                : status === "aprovada"
                  ? "Salvar decisões e aprovar de novo"
                  : "Aprovar prévia"}
            </Button>
            {!decidedAll && (
              <span className="text-xs text-warning-foreground">
                Itens já existentes sem decisão ficam pendentes na virada.
              </span>
            )}
            {status === "aprovada" && (
              <Badge variant="secondary">Aprovada em {formatDateTime(batch.approved_at)}</Badge>
            )}
          </div>

          {status === "aprovada" && (
            <div className="space-y-2 rounded-xl border p-3">
              <h4 className="font-semibold">Virada</h4>
              <p className="text-sm text-muted-foreground">
                Pause as vendas e entradas de estoque no Mercado Phone. O sistema lê o estoque
                completo de novo; se algo mudou desde a prévia, nada é gravado e você confere as
                diferenças.
              </p>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={paused} onCheckedChange={(v) => setPaused(v === true)} />
                As movimentações no Mercado Phone estão pausadas
              </label>
              <Button disabled={!paused || !!busy} onClick={() => setConfirmApply(true)}>
                {busy === "apply" ? "Lendo o Mercado Phone e aplicando…" : "Fazer a virada"}
              </Button>
              {diff && (
                <div className="text-sm">
                  <p className="font-medium text-destructive">Diferenças desde a prévia aprovada</p>
                  <ul className="list-disc pl-5">
                    {diff.added.map((d) => (
                      <li key={`a${d.id}`}>
                        Novo: {d.name} ({d.quantity})
                      </li>
                    ))}
                    {diff.removed.map((d) => (
                      <li key={`r${d.id}`}>
                        Saiu: {d.name} ({d.quantity})
                      </li>
                    ))}
                    {diff.changed.map((d) => (
                      <li key={`c${d.id}`}>
                        {d.name}: {d.detail}
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs text-muted-foreground">
                    Gere uma nova prévia, confira e aprove de novo antes da virada.
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {batch?.result && (status === "aplicada" || status === "concluida") && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="font-semibold">Relatório da migração</h4>
            <Badge variant={status === "concluida" ? "default" : "secondary"}>
              {status === "concluida"
                ? `Concluída em ${formatDateTime(batch.concluded_at)}`
                : `Aplicada em ${formatDateTime(batch.applied_at)} · aguardando sua conferência`}
            </Badge>
          </div>
          <Report result={batch.result} />
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">
              Todas as linhas ({batch.result.lines.length})
            </summary>
            <ul className="mt-2 max-h-80 space-y-1 overflow-y-auto">
              {batch.result.lines.map((l) => (
                <li key={l.key}>
                  {STATUS_LABEL[l.status] ?? l.status} · {l.label} · {n(l.units)} un.
                  {l.reason ? ` — ${l.reason}` : ""}
                </li>
              ))}
            </ul>
          </details>
          {status === "aplicada" && (
            <div className="space-y-2 border-t pt-3">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={checked} onCheckedChange={(v) => setChecked(v === true)} />
                Conferi o relatório e os itens em Aparelhos e Acessórios
              </label>
              <Button
                disabled={!checked || !!busy}
                onClick={() =>
                  void run(
                    "conclude",
                    () => concludeFn({ data: { storeId: store.id, batchId: batch.id } }),
                    "Virada concluída. O Gestão MLI é a fonte oficial do estoque.",
                  )
                }
              >
                <CheckCircle2 className="mr-1 h-4 w-4" />
                Concluir virada
              </Button>
            </div>
          )}
          {status === "concluida" && (
            <label className="flex items-center gap-3 border-t pt-3 text-sm">
              <Switch
                checked={state.stockQueryEnabled}
                disabled={!!busy}
                onCheckedChange={(v) =>
                  void run(
                    "query",
                    () => queryFn({ data: { storeId: store.id, enabled: v } }),
                    v
                      ? "Consulta ao Mercado Phone ligada."
                      : "Consulta ao Mercado Phone desligada.",
                  ).then(() => qc.invalidateQueries({ queryKey: ["mercado-phone"] }))
                }
              />
              Consulta de estoque ao Mercado Phone nesta loja{" "}
              {state.stockQueryEnabled ? "ligada" : "desligada"}
            </label>
          )}
        </div>
      )}

      <AlertDialog open={confirmApply} onOpenChange={setConfirmApply}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Fazer a virada do estoque?</AlertDialogTitle>
            <AlertDialogDescription>
              O sistema lê o Mercado Phone de novo. Se estiver igual à prévia aprovada, guarda uma
              cópia da origem e dos saldos locais e grava os itens em Aparelhos e Acessórios como
              migração de saldo, sem gerar venda, recebimento ou caixa.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction onClick={() => void apply()}>Fazer a virada</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
