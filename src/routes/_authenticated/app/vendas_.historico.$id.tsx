import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { formatBRL } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/format";
import { PageHeader } from "@/components/app/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export const Route = createFileRoute("/_authenticated/app/vendas_/historico/$id")({
  head: () => ({ meta: [{ title: "Venda do histórico — MLI Gestão" }, { name: "description", content: "Venda importada do Mercado Phone (somente leitura)." }, { property: "og:title", content: "Venda do histórico — MLI Gestão" }, { property: "og:description", content: "Venda importada do Mercado Phone (somente leitura)." }] }),
  component: HistoricalSalePage,
});

function HistoricalSalePage() {
  const { id } = Route.useParams();
  const { store } = useStore();
  const { data, isLoading, error } = useQuery({
    queryKey: ["historical-sales", store.id, id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("historical_sales")
        .select("*, clients(name), historical_sale_items(*), sale_history_imports(file_name, created_at)")
        .eq("store_id", store.id).eq("id", id).maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  const back = <Button variant="ghost" size="sm" asChild><Link to="/app/vendas"><ArrowLeft className="mr-1 h-4 w-4" />Vendas</Link></Button>;
  if (isLoading) return <div className="space-y-3">{back}<Skeleton className="h-40 rounded-xl" /></div>;
  if (error || !data) return <div className="space-y-3">{back}<p className="text-destructive">Venda do histórico não encontrada.</p></div>;

  const items = [...(data.historical_sale_items ?? [])].sort((a, b) => a.position - b.position);
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      {back}
      <PageHeader title={data.clients?.name ?? data.client_name} subtitle={`Venda de ${formatDate(data.sold_on)} · importada do Mercado Phone`} actions={<Badge variant="outline">Mercado Phone · histórico</Badge>} />
      <section className="grid gap-3 rounded-xl border bg-card p-4 text-sm sm:grid-cols-2">
        <Info label="Vendedor" value={data.seller_name ?? "Não informado"} />
        <Info label="Canal" value={data.channel ?? "Não informado"} />
        <Info label="Origem do cliente" value={data.lead_source ?? "Não informada"} />
        <Info label="Forma de pagamento" value={data.payment_method ?? "Não informada na planilha"} />
        <Info label="Cliente no cadastro" value={data.client_id ? "Ligado pelo telefone" : "Sem vínculo (só o nome)"} />
        <Info label="Arquivo" value={data.sale_history_imports ? `${data.sale_history_imports.file_name} · ${formatDateTime(data.sale_history_imports.created_at)}` : "—"} />
      </section>
      <section className="rounded-xl border bg-card p-4">
        <h2 className="mb-3 font-semibold">Itens</h2>
        <ul className="divide-y text-sm">
          {items.map((i) => (
            <li key={i.id} className="flex flex-wrap items-start gap-2 py-2">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{i.quantity > 1 ? `${i.quantity}x ` : ""}{i.description}</p>
                <p className="text-xs text-muted-foreground">
                  {[i.kind === "aparelho" ? "Aparelho" : "Produto", i.imei && `IMEI ${i.imei}`, i.condition, i.battery_health != null && `Bateria ${i.battery_health}%`, i.source_lines.length > 0 && `linha ${i.source_lines.join(", ")} da planilha`].filter(Boolean).join(" · ")}
                </p>
              </div>
              <p>{formatBRL(i.unit_price * i.quantity)}</p>
            </li>
          ))}
        </ul>
        <div className="mt-3 space-y-1 border-t pt-3 text-sm">
          {Number(data.discount) > 0 && <p className="flex justify-between"><span>Desconto</span><span>− {formatBRL(data.discount)}</span></p>}
          <p className="flex justify-between font-semibold"><span>Total</span><span>{formatBRL(data.total)}</span></p>
        </div>
      </section>
      {data.review_note && <p className="text-xs text-muted-foreground">{data.review_note}</p>}
      <p className="text-xs text-muted-foreground">Venda de histórico: não gerou movimentação de estoque, caixa, contas a receber ou comissão, e não tem recibo nem cancelamento no Gestão MLI.</p>
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="break-words">{value}</p>
    </div>
  );
}
