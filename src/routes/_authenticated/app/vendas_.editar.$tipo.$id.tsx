import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ArrowLeft, Check, Gift, Loader2, Plus, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { useStore } from "@/lib/store-context";
import { centsToDecimal, centsToInput, formatCents, parseBRLToCents, toCents } from "@/lib/money";
import { PAYMENT_LABEL, type PaymentMethod } from "@/lib/sales";
import { channelOptions, saleTypeOptions, usedOptions } from "@/lib/sale-form";
import { exchangeDifference, keptDiscount, type SavedItem } from "@/lib/sale-actions";
import { formatDateTime } from "@/lib/format";
import { SaleEditForm, type LoadedSale, type SaleEditProps } from "@/components/app/SaleEditForm";
import { Field } from "@/components/app/SaleFormParts";
import { SearchSelect } from "@/components/app/SearchSelect";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export const Route = createFileRoute("/_authenticated/app/vendas_/editar/$tipo/$id")({
  validateSearch: (s: Record<string, unknown>): { modo?: "troca" | undefined } => ({ modo: s["modo"] === "troca" ? "troca" : undefined }),
  head: () => ({ meta: [{ title: "Editar venda — MLI Gestão" }, { name: "description", content: "Editar, trocar ou devolver itens da venda." }] }),
  component: EditSalePage,
});

type NewItem = { key: string; name: string; hint: string; isDevice: boolean; quantity: string; price: string; stock: number };

function EditSalePage() {
  const { tipo, id } = Route.useParams();
  const { modo } = Route.useSearch();
  const { store } = useStore();
  const gestao = tipo === "gestao";
  const sale = useQuery({
    queryKey: ["sale-edit", store.id, tipo, id], gcTime: 0, staleTime: Infinity, refetchOnWindowFocus: false,
    queryFn: async (): Promise<LoadedSale> => {
      if (gestao) {
        const [s, d, p, pay] = await Promise.all([
          supabase.from("sales").select("*").eq("id", id).eq("store_id", store.id).maybeSingle(),
          supabase.from("sale_items").select("id, price, devices(model, storage, color, imei1)").eq("sale_id", id),
          supabase.from("sale_product_items").select("id, name, quantity, unit_price").eq("sale_id", id),
          supabase.from("sale_payments").select("id, method, amount, installments").eq("sale_id", id).order("created_at"),
        ]);
        const error = s.error ?? d.error ?? p.error ?? pay.error;
        if (error || !s.data) throw new Error("Venda não encontrada.");
        // O saldo gravado já considera recebimentos e reembolsos.
        const netReceivedCents = toCents(s.data.total) - toCents(s.data.trade_in_value) - toCents(s.data.balance);
        return {
          version: s.data.edited_at, code: String(s.data.receipt_number ?? "—"), date: formatDateTime(s.data.created_at), clientId: s.data.client_id ?? "", clientName: "", seller: s.data.seller_id ?? "", saleType: s.data.sale_type ?? "", channel: s.data.channel ?? "",
          delivery: s.data.delivery_type ?? "", note: s.data.internal_note ?? "", publicNote: s.data.notes ?? "", paymentText: "", discountCents: toCents(s.data.discount), tradeInCents: toCents(s.data.trade_in_value), netReceivedCents, cancelled: s.data.status === "cancelada",
          items: [
            ...(d.data ?? []).map((i) => ({ id: i.id, name: [i.devices?.model, i.devices?.storage].filter(Boolean).join(" "), detail: [i.devices?.color, i.devices?.imei1 && `IMEI ${i.devices.imei1}`].filter(Boolean).join(" · "), quantity: 1, priceCents: toCents(i.price), isDevice: true })),
            ...(p.data ?? []).map((i) => ({ id: i.id, name: i.name, detail: "", quantity: i.quantity, priceCents: toCents(i.unit_price), isDevice: false })),
          ],
          payments: (pay.data ?? []).map((x) => ({ id: x.id, method: x.method, amountCents: toCents(x.amount), installments: x.installments })),
        };
      }
      const { data: h, error } = await supabase.from("historical_sales").select("*, historical_sale_items(*)").eq("id", id).eq("store_id", store.id).maybeSingle();
      if (error || !h) throw new Error("Venda não encontrada.");
      return {
        version: h.edited_at, code: h.source_sale_id ?? "—", date: h.sold_on, clientId: h.client_id ?? "", clientName: h.client_name, seller: h.seller_name ?? "", saleType: h.lead_source ?? "", channel: h.channel ?? "", delivery: "", note: "", publicNote: "",
        paymentText: h.payment_method ?? "", discountCents: toCents(h.discount), tradeInCents: 0, netReceivedCents: toCents(h.total), cancelled: false, payments: [],
        items: [...h.historical_sale_items].sort((a, b) => a.position - b.position).map((i) => ({ id: i.id, name: i.description, detail: "", quantity: i.quantity, priceCents: toCents(i.unit_price), isDevice: i.kind === "aparelho" })),
      };
    },
  });
  const options = useQuery({
    queryKey: ["sale-edit-options", store.id],
    queryFn: async () => {
      const [c, d, a, m, h, s] = await Promise.all([
        supabase.from("clients").select("id, name, whatsapp, document, email, address, birth_date").eq("store_id", store.id).order("name"),
        supabase.from("devices").select("id, model, storage, color, imei1, imei2, serial_number, sale_price").eq("store_id", store.id).eq("status", "disponivel").is("archived_at", null).order("model"),
        supabase.from("accessories").select("id, name, quantity, sale_price, category").eq("store_id", store.id).eq("archived", false).gt("quantity", 0).order("name"),
        supabase.from("store_members").select("user_id, email, mp_seller_name, deactivated_at").eq("store_id", store.id),
        supabase.from("historical_sales").select("lead_source, channel, seller_name, payment_method").eq("store_id", store.id).order("sold_on", { ascending: false }).limit(500),
        supabase.from("sales").select("sale_type, channel").eq("store_id", store.id).limit(500),
      ]);
      const error = c.error ?? d.error ?? a.error ?? m.error ?? h.error ?? s.error;
      if (error) throw error;
      const hist = h.data ?? [], sales = s.data ?? [];
      return { clients: c.data ?? [], devices: d.data ?? [], products: a.data ?? [], members: (m.data ?? []).filter((x) => !x.deactivated_at),
        types: saleTypeOptions([...sales.map((x) => x.sale_type), ...hist.map((x) => x.lead_source)]), channels: channelOptions([...sales.map((x) => x.channel), ...hist.map((x) => x.channel)]),
        sellers: usedOptions([...hist.map((x) => x.seller_name), ...(m.data ?? []).map((x) => x.mp_seller_name)], []) };
    },
  });
  const error = sale.error ?? options.error;
  if (error) return <p role="alert" className="text-destructive">Não foi possível carregar a venda. <Link to="/app/vendas" className="underline">Voltar às vendas</Link></p>;
  if (!sale.data || !options.data) return <Skeleton className="h-96 rounded-xl" />;
  if (sale.data.cancelled) return <p>Venda cancelada não pode ser alterada. <Link to="/app/vendas" className="underline">Voltar às vendas</Link></p>;
  const Form = modo === "troca" ? ExchangeForm : SaleEditForm;
  return <Form key={`${id}-${sale.data.version}`} id={id} gestao={gestao} loaded={sale.data} options={options.data} />;
}

function ExchangeForm({ id, gestao, loaded, options }: SaleEditProps) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [removed, setRemoved] = useState<string[]>([]);
  const [damaged, setDamaged] = useState<string[]>([]);
  const [returnTo, setReturnTo] = useState("disponivel");
  const [added, setAdded] = useState<NewItem[]>([]);
  const [discount, setDiscount] = useState<string | null>(null);
  const [newPays, setNewPays] = useState<Array<{ key: string; method: PaymentMethod; amount: string; installments: string }>>([]);
  const [refundMethod, setRefundMethod] = useState("pix");
  const [reason, setReason] = useState("");

  const qty = (v: string) => (/^[1-9]\d{0,2}$/.test(v.trim()) ? Number(v) : null);
  // A quantidade digitada é a DEVOLVIDA.
  const [back, setBack] = useState<Record<string, string>>({});
  const keptQty = (i: SavedItem): number | null => {
    if (!removed.includes(i.id)) return i.quantity;
    const r = i.quantity === 1 ? 1 : qty(back[i.id] ?? String(i.quantity));
    return r == null || r > i.quantity ? null : i.quantity - r;
  };
  const lines = loaded.items.map((i) => ({ item: i, quantity: keptQty(i), price: i.priceCents }));
  const news = added.map((n) => ({ n, quantity: n.isDevice ? 1 : qty(n.quantity), price: parseBRLToCents(n.price) }));
  const originalGross = loaded.items.reduce((a, i) => a + i.priceCents * i.quantity, 0);
  const keptGross = lines.reduce((a, l) => a + (l.quantity ?? 0) * l.price, 0);
  const gross = keptGross + news.reduce((a, l) => a + (l.quantity ?? 0) * (l.price ?? 0), 0);
  const autoDiscount = keptDiscount(loaded.discountCents, originalGross, keptGross);
  const discountCents = discount == null ? autoDiscount : discount.trim() ? parseBRLToCents(discount) : 0;
  const total = gross - (discountCents ?? 0);
  const addedPay = newPays.reduce((a, p) => a + (parseBRLToCents(p.amount) ?? 0), 0);
  const difference = exchangeDifference(total, loaded.tradeInCents, loaded.netReceivedCents);
  const balance = difference - addedPay;

  const itemOptions = [
    ...options.devices.map((x) => ({ value: `d:${x.id}`, label: [x.model, x.storage].filter(Boolean).join(" "), hint: [x.color, x.imei1 && `IMEI ${x.imei1}`, x.sale_price != null && formatCents(toCents(x.sale_price))].filter(Boolean).join(" · "), search: [x.imei1, x.imei2, x.serial_number].filter(Boolean).join(" ") })),
    ...options.products.map((x) => ({ value: `p:${x.id}`, label: x.name, hint: `Saldo ${x.quantity}${x.sale_price != null ? ` · ${formatCents(toCents(x.sale_price))}` : ""}`, search: x.category ?? "" })),
  ].filter((o) => !added.some((n) => n.key === o.value));
  function add(key: string) {
    const dev = options.devices.find((x) => `d:${x.id}` === key), prod = options.products.find((x) => `p:${x.id}` === key), o = itemOptions.find((x) => x.value === key);
    const price = dev?.sale_price ?? prod?.sale_price;
    if (o) setAdded((l) => [...l, { key, name: o.label, hint: o.hint, isDevice: !!dev, quantity: "1", price: price != null ? centsToInput(toCents(price)) : "", stock: prod?.quantity ?? 1 }]);
  }

  async function save() {
    if (busy) return;
    const fail = (m: string) => { toast.error(m); };
    if (lines.some((l) => l.quantity == null) || news.some((l) => l.quantity == null)) return fail("Confira as quantidades.");
    if (news.some((l) => l.price == null)) return fail("Informe o valor de cada item (0,00 para brinde).");
    if (gestao && news.some((l) => l.n.isDevice && !l.price)) return fail("Aparelho precisa de valor.");
    if (news.some((l) => (l.quantity ?? 0) > l.n.stock)) return fail("Quantidade acima do saldo do estoque.");
    if (discountCents == null || discountCents > gross) return fail("Desconto inválido.");
    if (!lines.some((l) => l.quantity) && !news.length) return fail("Todos os itens saíram. Para desfazer a venda inteira, use Cancelar a venda.");
    if (newPays.some((p) => !parseBRLToCents(p.amount))) return fail("Informe o valor de cada pagamento.");
    if (!removed.length) return fail("Marque o que o cliente está devolvendo.");
    if (!reason.trim()) return fail("Informe o motivo da troca ou devolução.");
    if (gestao && difference > 0 && balance < 0) return fail("O pagamento informado passa da diferença.");
    const data: Record<string, unknown> = {
      version: loaded.version, reason, damaged: damaged.filter((x) => removed.includes(x)), return_to: returnTo,
      items: [
        ...lines.filter((l) => l.quantity).map((l) => ({ id: l.item.id, quantity: l.quantity, price: centsToDecimal(l.price) })),
        ...news.map((l) => ({ [l.n.isDevice ? "device_id" : "accessory_id"]: l.n.key.slice(2), quantity: l.quantity, price: centsToDecimal(l.price!) })),
      ],
    };
    if (discountCents !== loaded.discountCents) data["discount"] = centsToDecimal(discountCents);
    if (gestao && difference > 0 && newPays.length) data["add_payments"] = newPays.map((p) => ({ method: p.method, amount: centsToDecimal(parseBRLToCents(p.amount)!), installments: p.installments || null }));
    if (gestao && difference < 0) data["refund"] = { amount: centsToDecimal(-difference), method: refundMethod };
    setBusy(true);
    const res = gestao ? await supabase.rpc("sale_edit", { _sale_id: id, _data: data as Json, _mode: "troca" }) : await supabase.rpc("historical_sale_edit", { _id: id, _data: data as Json, _mode: "troca" });
    setBusy(false);
    if (res.error) return fail(res.error.message);
    toast.success("Troca/devolução registrada.");
    for (const w of (res.data as { warnings?: string[] } | null)?.warnings ?? []) toast.warning(w, { duration: 12_000 });
    void qc.invalidateQueries();
    void (gestao ? navigate({ to: "/app/vendas/$id", params: { id } }) : navigate({ to: "/app/vendas/historico/$id", params: { id } }));
    return;
  }

  const clientName = options.clients.find((c) => c.id === loaded.clientId)?.name ?? loaded.clientName;
  return (
    <div className="mx-auto max-w-5xl space-y-4 pb-24">
      <Link to="/app/vendas" className="inline-flex items-center text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="mr-1 h-4 w-4" />Vendas</Link>
      <div>
        <h1 className="text-2xl font-semibold">Troca de produtos · {loaded.code}</h1>
        <p className="text-sm text-muted-foreground">{clientName || "Cliente não identificado"}</p>
      </div>
      {!gestao && <p className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">Esta venda veio do Mercado Phone. O que você mudar aqui vale só no Gestão MLI: <strong>lá continua como está</strong>.</p>}

      <Card title="Produtos para devolução" hint="Marque os itens que o cliente está devolvendo.">
        <ul className="divide-y">
          {loaded.items.map((i) => {
            const out = removed.includes(i.id);
            const toggle = () => setRemoved((l) => (out ? l.filter((x) => x !== i.id) : [...l, i.id]));
            return (
              <li key={i.id} className="flex flex-wrap items-end gap-3 py-3">
                <Checkbox className="mb-2" checked={out} onCheckedChange={toggle} aria-label={`Devolver ${i.name}`} />
                <div className="min-w-52 flex-1"><p className="break-words text-sm font-medium">{i.name}{i.priceCents === 0 && <Badge variant="secondary" className="ml-2">Brinde</Badge>}</p><p className="text-xs text-muted-foreground">{[i.detail, `${i.quantity} × ${formatCents(i.priceCents)}`].filter(Boolean).join(" · ")}</p></div>
                {out && <>
                  {i.quantity > 1 && <Field label="Qtd. devolvida" id={`q-${i.id}`} className="w-28"><Input id={`q-${i.id}`} inputMode="numeric" value={back[i.id] ?? String(i.quantity)} onChange={(e) => setBack((b) => ({ ...b, [i.id]: e.target.value }))} /></Field>}
                  <label className="mb-2 flex items-center gap-2 text-sm"><Checkbox checked={damaged.includes(i.id)} onCheckedChange={(v) => setDamaged((l) => (v ? [...l, i.id] : l.filter((x) => x !== i.id)))} />Danificado</label>
                </>}
              </li>
            );
          })}
        </ul>
        {removed.length > 0 && <Field label="Destino dos aparelhos devolvidos" id="destino" className="mt-3 max-w-xs"><Select value={returnTo} onValueChange={setReturnTo}><SelectTrigger id="destino"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="disponivel">Disponível para venda</SelectItem><SelectItem value="em_assistencia">Assistência</SelectItem></SelectContent></Select></Field>}
        <p className="mt-2 text-xs text-muted-foreground">Danificado: aparelho vai para a assistência; acessório não volta ao saldo.</p>
      </Card>

      <Card title="Produtos novos" hint="O que o cliente leva no lugar dos devolvidos. Deixe vazio se for só devolução.">
        <SearchSelect id="novo-item" value="" placeholder="Buscar aparelho ou acessório do estoque" options={itemOptions} onChange={add} />
        <ul className="divide-y">{added.map((n) => {
          const upd = (p: Partial<NewItem>) => setAdded((l) => l.map((x) => (x.key === n.key ? { ...x, ...p } : x)));
          return <li key={n.key} className="flex flex-wrap items-end gap-3 py-3">
            <div className="min-w-52 flex-1"><p className="break-words text-sm font-medium">{n.name}</p><p className="text-xs text-muted-foreground">{n.hint}</p></div>
            {!n.isDevice && <Field label="Quantidade" id={`q-${n.key}`} className="w-24"><Input id={`q-${n.key}`} inputMode="numeric" value={n.quantity} onChange={(e) => upd({ quantity: e.target.value })} /></Field>}
            <Field label="Valor unitário (R$)" id={`v-${n.key}`} className="w-36"><Input id={`v-${n.key}`} inputMode="decimal" value={n.price} onChange={(e) => upd({ price: e.target.value })} /></Field>
            {!n.isDevice && <Button type="button" variant="outline" onClick={() => upd({ price: "0,00" })}><Gift className="mr-1 h-4 w-4" />Brinde</Button>}
            <Button type="button" variant="ghost" size="icon" aria-label={`Retirar ${n.name}`} onClick={() => setAdded((l) => l.filter((x) => x.key !== n.key))}><Trash2 className="h-4 w-4" /></Button>
          </li>;
        })}</ul>
      </Card>

      {gestao && difference > 0 && <Card title="Pagamento da diferença">
        <ul className="divide-y">{newPays.map((p) => {
          const upd = (x: Partial<typeof p>) => setNewPays((l) => l.map((y) => (y.key === p.key ? { ...y, ...x } : y)));
          return <li key={p.key} className="flex flex-wrap items-end gap-3 py-3">
            <Field label="Forma" id={`f-${p.key}`} className="w-44"><Select value={p.method} onValueChange={(v) => upd({ method: v as PaymentMethod, installments: "" })}><SelectTrigger id={`f-${p.key}`}><SelectValue /></SelectTrigger><SelectContent>{(Object.keys(PAYMENT_LABEL) as PaymentMethod[]).filter((m) => m !== "crediario").map((m) => <SelectItem key={m} value={m}>{PAYMENT_LABEL[m]}</SelectItem>)}</SelectContent></Select></Field>
            <Field label="Valor (R$)" id={`a-${p.key}`} className="w-36"><Input id={`a-${p.key}`} inputMode="decimal" value={p.amount} onChange={(e) => upd({ amount: e.target.value })} /></Field>
            {p.method === "cartao_credito" && <Field label="Parcelas" id={`n-${p.key}`} className="w-24"><Input id={`n-${p.key}`} inputMode="numeric" maxLength={2} value={p.installments} onChange={(e) => upd({ installments: e.target.value.replace(/\D/g, "") })} /></Field>}
            <Button type="button" variant="ghost" size="icon" aria-label="Retirar pagamento novo" onClick={() => setNewPays((l) => l.filter((y) => y.key !== p.key))}><Trash2 className="h-4 w-4" /></Button>
          </li>;
        })}</ul>
        <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => setNewPays((l) => [...l, { key: crypto.randomUUID(), method: "pix", amount: balance > 0 ? centsToInput(balance) : "", installments: "" }])}><Plus className="mr-1 h-4 w-4" />Adicionar pagamento</Button>
      </Card>}

      <Card title="Motivo e acerto">
        <Field label="Motivo" id="motivo"><Textarea id="motivo" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {gestao && difference < 0 && <Field label={`Devolver ${formatCents(-difference)} ao cliente por`} id="reembolso" className="mt-3 max-w-xs"><Select value={refundMethod} onValueChange={setRefundMethod}><SelectTrigger id="reembolso"><SelectValue /></SelectTrigger><SelectContent>{(["pix", "dinheiro", "cartao_credito", "cartao_debito", "outro"] as const).map((m) => <SelectItem key={m} value={m}>{PAYMENT_LABEL[m]}</SelectItem>)}</SelectContent></Select><p className="text-xs text-muted-foreground">Ao salvar, a saída é registrada no Caixa. O dinheiro você devolve ao cliente.</p></Field>}
        {!gestao && difference !== 0 && <p className="mt-3 text-sm">{difference > 0 ? `Diferença a receber do cliente: ${formatCents(difference)}` : `A devolver ao cliente: ${formatCents(-difference)}`}. Venda do Mercado Phone não entra no caixa do Gestão: acerte o valor e registre por lá.</p>}
      </Card>

      <div className="sticky bottom-20 z-10 flex flex-wrap items-end justify-between gap-3 rounded-xl border bg-card p-4 shadow-lg md:bottom-4">
        <Field label="Desconto (R$)" id="desconto" className="w-32"><Input id="desconto" inputMode="decimal" value={discount ?? (autoDiscount ? centsToInput(autoDiscount) : "")} onChange={(e) => setDiscount(e.target.value)} /></Field>
        <div className="text-sm"><p>Total: <strong className="text-lg">{formatCents(total)}</strong></p>{gestao && <p className={balance ? "text-warning-foreground" : "text-muted-foreground"}>{balance < 0 ? `${newPays.length ? "Pago a mais" : "A devolver"}: ${formatCents(-balance)}` : `Saldo: ${formatCents(balance)}`}</p>}</div>
        <Button className="bg-success text-success-foreground hover:bg-success/90" disabled={busy} onClick={() => void save()}>{busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Check className="mr-1 h-4 w-4" />}Finalizar troca</Button>
      </div>
    </div>
  );
}

function Card({ title, hint, children }: { title: string; hint?: string | undefined; children: ReactNode }) {
  return <section className="rounded-xl border bg-card"><div className="border-b px-4 py-3"><h2 className="font-semibold">{title}</h2>{hint && <p className="text-xs text-muted-foreground">{hint}</p>}</div><div className="p-4">{children}</div></section>;
}
