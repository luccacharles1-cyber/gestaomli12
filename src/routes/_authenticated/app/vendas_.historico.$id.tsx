import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { centsToDecimal, centsToInput, formatBRL, parseBRLToCents, toCents } from "@/lib/money";
import { Input } from "@/components/ui/input";
import { formatDate, formatDateTime } from "@/lib/format";
import { SaleActionsMenu, SaleInvoiceMenu } from "@/components/app/SaleActions";
import { CustomerReceipt } from "@/components/app/CustomerReceipt";
import { StoreReceipt } from "@/components/app/CustomReceipt";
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
  const navigate = useNavigate();
  const events = useQuery({
    queryKey: ["historical-sale-events", id],
    queryFn: async () => (await supabase.from("historical_sale_events").select("id, event, detail, created_at").eq("store_id", store.id).eq("historical_sale_id", id).order("created_at")).data ?? [],
  });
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
      <PageHeader title={data.clients?.name ?? data.client_name} subtitle={`Venda de ${formatDate(data.sold_on)} · importada do Mercado Phone`} actions={<div className="flex flex-wrap items-center gap-2"><Badge variant="outline">Mercado Phone · histórico</Badge><SaleActionsMenu onCancelled={() => void navigate({ to: "/app/vendas" })} row={{ kind: "mercado_phone", id, code: data.source_sale_id ?? "—", client: data.clients?.name ?? data.client_name, balanceCents: 0, status: "concluida" }} /><SaleInvoiceMenu row={{ kind: "mercado_phone", id, code: data.source_sale_id ?? "—", client: data.client_name, balanceCents: 0, status: "concluida" }} /></div>} />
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
      <div className="flex flex-wrap gap-2"><CustomerReceipt source={{ sale: data }} /><StoreReceipt source={{ sale: data }} /></div>
      {!data.stock_applied_at && <ApplyStock saleId={data.id} />}
      <ProfitCard saleId={data.id} total={data.total} />
      <DeleteSale saleId={data.id} label={`${data.source_sale_id ? `venda ${data.source_sale_id}` : "esta venda"} de ${formatDate(data.sold_on)} (${formatBRL(data.total)})`} />
      {data.review_note && <p className="text-xs text-muted-foreground">{data.review_note}</p>}
      <p className="text-xs text-muted-foreground">Venda de histórico: não gerou caixa, contas a receber ou comissão.</p>
      {!!events.data?.length && <section className="rounded-xl border bg-card p-4 text-sm"><h2 className="mb-2 font-semibold">Histórico de alterações</h2><ul className="space-y-1">{events.data.map((e) => { const reason = (e.detail as { reason?: string } | null)?.reason; return <li key={e.id} className="flex justify-between gap-2"><span>{e.event === "troca" ? "Troca/devolução" : "Venda editada"}{reason ? ` · ${reason}` : ""}</span><span className="shrink-0 text-muted-foreground">{formatDateTime(e.created_at)}</span></li>; })}</ul></section>}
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

/** Lucro da venda no Mercado Phone (entra no "Lucro bruto das vendas" do Dashboard). Só quem vê custos. */
function ProfitCard({ saleId, total }: { saleId: string; total: number | string }) {
  const { store, perms } = useStore();
  const qc = useQueryClient();
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = ["historical-profit", saleId];
  const { data } = useQuery({
    queryKey: key,
    enabled: perms.viewCosts,
    queryFn: async () => (await supabase.from("historical_sale_profits").select("profit, source, updated_at").eq("historical_sale_id", saleId).maybeSingle()).data,
  });
  if (!perms.viewCosts) return null;
  const canEdit = perms.manageTeam;
  const shown = value ?? (data ? centsToInput(toCents(data.profit)) : "");
  async function save(clear = false) {
    const cents = clear ? null : parseBRLToCents(shown);
    if (!clear && cents == null) { toast.error("Informe o lucro em reais."); return; }
    if (cents != null && cents > toCents(total)) { toast.error("O lucro não pode ser maior que o total da venda."); return; }
    setBusy(true);
    const { data: r, error } = await supabase.rpc("historical_sale_set_profits", {
      _store_id: store.id, _source: "manual", _rows: [{ historical_sale_id: saleId, profit: cents == null ? null : centsToDecimal(cents) }],
    });
    setBusy(false);
    const st = (r as { results?: Array<{ status: string }> } | null)?.results?.[0]?.status;
    if (error || (st !== "atualizada" && st !== "removido")) { toast.error(error?.message ?? "Não foi possível salvar o lucro."); return; }
    toast.success(clear ? "Lucro removido." : "Lucro salvo. O Dashboard já considera este valor.");
    setValue(null);
    void qc.invalidateQueries();
  }
  return (
    <section className="space-y-2 rounded-xl border bg-card p-4 text-sm">
      <h2 className="font-semibold">Lucro no Mercado Phone</h2>
      <p className="text-xs text-muted-foreground">
        {data
          ? `Informado ${data.source === "relatorio" ? "pelo relatório importado" : "manualmente"} em ${formatDateTime(data.updated_at)}. Entra no Lucro bruto das vendas do Dashboard.`
          : "Sem lucro informado: esta venda fica fora do Lucro bruto das vendas. Copie o valor da coluna Lucro do Mercado Phone."}
      </p>
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input className="w-40" inputMode="decimal" placeholder="Lucro (R$)" value={shown} onChange={(e) => setValue(e.target.value)} />
          <Button size="sm" disabled={busy} onClick={() => void save()}>Salvar lucro</Button>
          {data && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(true)}>Remover</Button>}
        </div>
      ) : (
        <p className="font-medium">{data ? formatBRL(data.profit) : "Não informado"}</p>
      )}
    </section>
  );
}

/** Excluir venda importada (dono ou quem gerencia a equipe). Aparelhos baixados por ela voltam ao estoque. */
function DeleteSale({ saleId, label }: { saleId: string; label: string }) {
  const { perms } = useStore();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  if (!perms.manageTeam) return null;
  async function remove() {
    setBusy(true);
    const { data, error } = await supabase.rpc("historical_sale_delete", { _id: saleId });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    const back = (data as { devices_back?: number } | null)?.devices_back ?? 0;
    toast.success(back ? `Venda excluída. ${back} aparelho(s) voltaram para o estoque.` : "Venda excluída.");
    await qc.invalidateQueries();
    void navigate({ to: "/app/vendas" });
  }
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" className="text-destructive"><Trash2 className="mr-1 h-4 w-4" />Excluir venda</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Excluir venda importada</DialogTitle>
          <DialogDescription>Excluir {label}?</DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-1 pl-4 text-sm">
          <li>A venda sai de Vendas, do Dashboard e dos relatórios (faturamento, quantidade e lucro).</li>
          <li>Aparelhos que tiveram baixa por causa dela voltam para disponível.</li>
          <li>Não mexe no Mercado Phone, no caixa nem em outras vendas. Dá para importar a venda de novo depois.</li>
        </ul>
        <DialogFooter>
          <Button variant="destructive" disabled={busy} onClick={() => void remove()}>{busy ? "Excluindo…" : "Excluir venda"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Venda importada sem baixa: dá baixa no estoque e calcula o lucro pelos custos (uma vez só). */
function ApplyStock({ saleId }: { saleId: string }) {
  const { perms } = useStore();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  if (!perms.manageTeam) return null;
  async function run() {
    setBusy(true);
    const { data, error } = await supabase.rpc("historical_sale_apply_stock", { _id: saleId });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    const x = data as { devices: number; accessories: number; missing: string[] };
    toast.success(`Baixa feita: ${x.devices} aparelho(s) e ${x.accessories} unidade(s) de acessório.${x.missing.length ? ` ${x.missing.length} item(ns) não encontrados no estoque.` : ""}`);
    void qc.invalidateQueries();
  }
  return (
    <section className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
      <p className="font-medium">Esta venda ainda não deu baixa no estoque do Gestão MLI.</p>
      <p className="text-xs text-muted-foreground">Só use se os itens dela ainda estiverem no estoque (o relatório de estoque não foi importado depois da venda).</p>
      <Button size="sm" disabled={busy} onClick={() => void run()}>{busy ? "Dando baixa…" : "Dar baixa no estoque"}</Button>
    </section>
  );
}
