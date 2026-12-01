import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import { useStore } from "@/lib/store-context";
import { mercadoPhoneInventoryAll } from "@/lib/mercado-phone.functions";
import { StockMigration } from "@/components/app/StockMigration";
import { formatBRL } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Result = Awaited<ReturnType<typeof mercadoPhoneInventoryAll>>;
type Item = Result["items"][number];

const title = (i: Item) => i.aparelhoDescricao || i.nome || i.descricao || "Produto sem nome";
const battery = (v: Item["saudeBateria"]) => (v === null || v === "" || Number(v) === 0 ? null : `${v}%`);
const n = (v: number) => v.toLocaleString("pt-BR");

/**
 * Estoque → Mercado Phone: consulta somente leitura (sem custos). O servidor lê todas as páginas e guarda
 * por 60 s; a tela não consulta de novo ao focar a janela nem ao digitar (busca e filtros são locais) e,
 * depois de um 429, espera o tempo informado pela API antes de permitir outra consulta.
 */
export function MercadoPhoneStock({ queryEnabled = true }: { queryEnabled?: boolean }) {
  const { store } = useStore();
  const qc = useQueryClient();
  const fetchAll = useServerFn(mercadoPhoneInventoryAll);
  const [q, setQ] = useState("");
  const [tipo, setTipo] = useState("todos");
  const [zeroed, setZeroed] = useState(false);
  const fresh = useRef(false);
  const [blockedUntil, setBlockedUntil] = useState(0);
  const [now, setNow] = useState(Date.now());

  const opts = { staleTime: 5 * 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false } as const;
  const load = (z: boolean) => async () => {
    const r = await fetchAll({ data: { storeId: store.id, zeroed: z, fresh: fresh.current } });
    fresh.current = false;
    if (r.retryAfter) setBlockedUntil(Date.now() + r.retryAfter * 1000);
    return r;
  };
  const stock = useQuery({ queryKey: ["mercado-phone", store.id, "estoque"], queryFn: load(false), enabled: queryEnabled, ...opts });
  const zero = useQuery({ queryKey: ["mercado-phone", store.id, "zerados"], queryFn: load(true), enabled: queryEnabled && zeroed, ...opts });

  const wait = Math.max(0, Math.ceil((blockedUntil - now) / 1000));
  useEffect(() => {
    if (blockedUntil <= Date.now()) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [blockedUntil]);

  function refresh() {
    if (wait > 0) return;
    fresh.current = true;
    qc.invalidateQueries({ queryKey: ["mercado-phone", store.id] });
  }

  const results = [stock.data, zeroed ? zero.data : undefined].filter(Boolean) as Result[];
  const items = useMemo(() => results.flatMap((r) => r.items), [stock.data, zero.data, zeroed]); // eslint-disable-line react-hooks/exhaustive-deps
  const errorMsg = results.find((r) => r.error)?.error ?? (stock.error instanceof Error ? stock.error.message : null);
  const isFetching = stock.isFetching || zero.isFetching;
  const tipos = useMemo(() => [...new Set(items.map((i) => i.tipoProdutoDescricao ?? "Sem tipo"))].sort((a, b) => a.localeCompare(b, "pt-BR")), [items]);
  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    const digits = term.replace(/\D/g, "");
    return items.filter((i) => {
      if (tipo !== "todos" && (i.tipoProdutoDescricao ?? "Sem tipo") !== tipo) return false;
      if (!term) return true;
      const hay = [title(i), i.nome, i.descricao, i.codigoProduto, i.sku, i.serialNumber].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(term) || (digits.length >= 3 && [i.imei, i.imei2].some((x) => x?.includes(digits)));
    });
  }, [items, q, tipo]);
  const units = filtered.reduce((a, i) => a + Math.max(0, Number(i.quantidade) || 0), 0);
  const partial = results.some((r) => !r.complete);
  const showCost = results.length > 0 && results.every((r) => r.costIncluded);
  const withPrice = filtered.filter((i) => i.precoVenda != null).length;

  if (!queryEnabled) {
    return (
      <div className="space-y-4">
        <StockMigration />
        <p className="text-sm text-muted-foreground">A consulta de estoque ao Mercado Phone está desligada nesta loja. O estoque oficial está em Aparelhos e Acessórios.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <StockMigration />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl text-sm text-muted-foreground">
          Estoque da loja no Mercado Phone. <Badge variant="secondary">Somente leitura</Badge> Nada aqui altera o Mercado Phone nem o estoque do Gestão MLI; o custo só aparece para quem tem permissão de ver custos.
        </div>
        <Button size="sm" variant="outline" disabled={isFetching || wait > 0} onClick={refresh}>
          <RefreshCw className={`mr-1 h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />{wait > 0 ? `Aguarde ${wait}s` : "Atualizar"}
        </Button>
      </div>

      <div className="grid gap-2 md:grid-cols-[1fr_auto_auto] md:items-center">
        <div className="relative">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" placeholder="Buscar por produto, IMEI, série ou código" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Select value={tipo} onValueChange={setTipo}>
          <SelectTrigger className="md:w-48"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="todos">Todos os tipos</SelectItem>{tipos.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
        </Select>
        <label className="flex items-center gap-2 text-sm"><Checkbox checked={zeroed} onCheckedChange={(v) => setZeroed(v === true)} />Incluir itens zerados</label>
      </div>

      {errorMsg && (
        <p role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300">
          {errorMsg}{wait > 0 ? ` Nova consulta liberada em ${wait}s.` : ""}{results.some((r) => r.cached && r.items.length) ? " Mostrando a última leitura completa." : ""}
        </p>
      )}

      {stock.isLoading ? <Skeleton className="h-64 rounded-xl" />
        : !results.length || (stock.data && !stock.data.complete && !stock.data.items.length) ? null
        : (
          <>
            <p className="text-xs text-muted-foreground">
              A API informa <strong className="text-foreground">{n(stock.data?.total ?? 0)}</strong> produto(s) com estoque
              {zeroed && zero.data ? <> e <strong className="text-foreground">{n(zero.data.total)}</strong> zerado(s)</> : zeroed && zero.isFetching ? " (carregando zerados…)" : ""}
              {" · "}exibindo {n(filtered.length)} de {n(items.length)} · {n(units)} unidade(s)
              {stock.data ? ` · consultado em ${formatDateTime(stock.data.fetchedAt)}` : ""}
              {partial ? " · leitura incompleta" : ""}
              {" · "}{n(withPrice)} com preço de venda{withPrice < filtered.length ? ` (${n(filtered.length - withPrice)} sem preço informado pela API)` : ""}
            </p>
            <div className="overflow-x-auto rounded-xl border bg-card">
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="p-3">Produto</th><th className="hidden p-3 sm:table-cell">Tipo</th><th className="p-3">IMEI / série</th>
                  <th className="p-3 text-right">Qtd</th><th className="hidden p-3 text-right md:table-cell">Preço de venda</th>{showCost && <th className="hidden p-3 text-right md:table-cell">Custo</th>}
                  <th className="hidden p-3 lg:table-cell">Bateria</th><th className="hidden p-3 lg:table-cell">Entrada</th>
                </tr></thead>
                <tbody>
                  {filtered.map((i, idx) => (
                    <tr key={i.id ?? `x${idx}`} className="border-b last:border-0">
                      <td className="p-3"><p className="font-medium">{title(i)}</p>{(i.codigoProduto || i.sku) && <p className="text-xs text-muted-foreground">Cód. {i.codigoProduto ?? i.sku}</p>}</td>
                      <td className="hidden p-3 text-muted-foreground sm:table-cell">{i.tipoProdutoDescricao ?? "—"}</td>
                      <td className="p-3 font-mono text-xs">{i.imei ?? i.serialNumber ?? "—"}{i.imei2 && <span className="block text-muted-foreground">{i.imei2}</span>}</td>
                      <td className="p-3 text-right">{i.quantidade ?? "—"}</td>
                      <td className="hidden p-3 text-right md:table-cell">{i.precoVenda != null ? formatBRL(i.precoVenda) : <span className="text-muted-foreground">Preço indisponível</span>}{i.precoPrazo != null && <span className="block text-xs text-muted-foreground">a prazo {formatBRL(i.precoPrazo)}</span>}</td>
                      {showCost && <td className="hidden p-3 text-right text-muted-foreground md:table-cell">{i.custo != null ? formatBRL(i.custo) : "—"}</td>}
                      <td className="hidden p-3 lg:table-cell">{battery(i.saudeBateria) ?? "—"}</td>
                      <td className="hidden p-3 text-muted-foreground lg:table-cell">{i.dataEntrada ? formatDate(i.dataEntrada) : "—"}</td>
                    </tr>
                  ))}
                  {!filtered.length && <tr><td colSpan={showCost ? 8 : 7} className="p-6 text-center text-muted-foreground">{items.length ? "Nenhum produto com esses filtros." : "Nenhum produto no estoque do Mercado Phone."}</td></tr>}
                </tbody>
              </table>
            </div>
          </>
        )}
    </div>
  );
}
