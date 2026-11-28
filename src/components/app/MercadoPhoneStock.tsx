import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useMemo, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import { useStore } from "@/lib/store-context";
import { mercadoPhoneInventory } from "@/lib/mercado-phone.functions";
import { formatBRL } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Item = Awaited<ReturnType<typeof mercadoPhoneInventory>>["items"][number];
const MAX_PAGES = 20; // até 6.000 itens (300 por página)

const title = (i: Item) => i.aparelhoDescricao || i.nome || i.descricao || "Produto sem nome";
const battery = (v: Item["saudeBateria"]) => (v === null || v === "" || Number(v) === 0 ? null : `${v}%`);

/** Estoque → Mercado Phone: consulta somente leitura do estoque da loja no Mercado Phone (sem custos). */
export function MercadoPhoneStock() {
  const { store } = useStore();
  const fetchPage = useServerFn(mercadoPhoneInventory);
  const [q, setQ] = useState("");
  const [tipo, setTipo] = useState("todos");
  const { data, isLoading, isFetching, error, refetch, dataUpdatedAt } = useQuery({
    queryKey: ["mercado-phone-inventory", store.id],
    staleTime: 60_000,
    queryFn: async () => {
      const items: Item[] = [];
      let total = 0;
      for (let page = 1; page <= MAX_PAGES; page++) {
        const r = await fetchPage({ data: { storeId: store.id, page, limit: 300 } });
        total = r.total; items.push(...r.items);
        if (items.length >= r.total || r.items.length === 0) break;
      }
      return { items, total };
    },
  });

  const items = data?.items ?? [];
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
  const units = filtered.reduce((a, i) => a + (Number(i.quantidade) || 0), 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl text-sm text-muted-foreground">
          Estoque da loja no Mercado Phone, consultado em tempo real. <Badge variant="secondary">Somente leitura</Badge> Nada aqui altera o Mercado Phone nem o estoque do Gestão MLI; custos não são exibidos.
        </div>
        <Button size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}><RefreshCw className={`mr-1 h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />Atualizar</Button>
      </div>

      <div className="grid gap-2 md:grid-cols-[1fr_auto]">
        <div className="relative">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" placeholder="Buscar por produto, IMEI, série ou código" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Select value={tipo} onValueChange={setTipo}>
          <SelectTrigger className="md:w-48"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="todos">Todos os tipos</SelectItem>{tipos.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
        </Select>
      </div>

      {isLoading ? <Skeleton className="h-64 rounded-xl" />
        : error ? <p className="rounded-xl border bg-card p-6 text-sm text-destructive">{error instanceof Error ? error.message : "Erro ao consultar o Mercado Phone."}</p>
        : (
          <>
            <p className="text-xs text-muted-foreground">
              {filtered.length} de {data?.total ?? 0} produto(s) · {units} unidade(s){dataUpdatedAt ? ` · consultado em ${formatDateTime(new Date(dataUpdatedAt))}` : ""}
              {data && data.items.length < data.total ? ` · exibindo os primeiros ${data.items.length}` : ""}
            </p>
            <div className="overflow-x-auto rounded-xl border bg-card">
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="p-3">Produto</th><th className="hidden p-3 sm:table-cell">Tipo</th><th className="p-3">IMEI / série</th>
                  <th className="p-3 text-right">Qtd</th><th className="hidden p-3 text-right md:table-cell">Preço</th>
                  <th className="hidden p-3 lg:table-cell">Bateria</th><th className="hidden p-3 lg:table-cell">Entrada</th>
                </tr></thead>
                <tbody>
                  {filtered.map((i, n) => (
                    <tr key={i.id ?? `x${n}`} className="border-b last:border-0">
                      <td className="p-3"><p className="font-medium">{title(i)}</p>{(i.codigoProduto || i.sku) && <p className="text-xs text-muted-foreground">Cód. {i.codigoProduto ?? i.sku}</p>}</td>
                      <td className="hidden p-3 text-muted-foreground sm:table-cell">{i.tipoProdutoDescricao ?? "—"}</td>
                      <td className="p-3 font-mono text-xs">{i.imei ?? i.serialNumber ?? "—"}{i.imei2 && <span className="block text-muted-foreground">{i.imei2}</span>}</td>
                      <td className="p-3 text-right">{i.quantidade ?? "—"}</td>
                      <td className="hidden p-3 text-right md:table-cell">{i.valorVenda ? formatBRL(i.valorVenda) : <span className="text-muted-foreground">Sem preço</span>}</td>
                      <td className="hidden p-3 lg:table-cell">{battery(i.saudeBateria) ?? "—"}</td>
                      <td className="hidden p-3 text-muted-foreground lg:table-cell">{i.dataEntrada ? formatDate(i.dataEntrada) : "—"}</td>
                    </tr>
                  ))}
                  {!filtered.length && <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">{items.length ? "Nenhum produto com esses filtros." : "Nenhum produto no estoque do Mercado Phone."}</td></tr>}
                </tbody>
              </table>
            </div>
          </>
        )}
    </div>
  );
}
