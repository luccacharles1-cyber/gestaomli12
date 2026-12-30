import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ArrowLeft, Check, Gift, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { useStore } from "@/lib/store-context";
import { centsToDecimal, centsToInput, formatCents, parseBRLToCents, toCents } from "@/lib/money";
import { PAYMENT_LABEL, type PaymentMethod } from "@/lib/sales";
import { DELIVERY_OPTIONS, channelOptions, saleTypeOptions, usedOptions } from "@/lib/sale-form";
import { exchangeDifference, keptDiscount, type SavedItem } from "@/lib/sale-actions";
import { formatDateTime, todayISO } from "@/lib/format";
import { SearchSelect } from "@/components/app/SearchSelect";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export const Route = createFileRoute("/_authenticated/app/vendas_/editar/$tipo/$id")({
  validateSearch: (s: Record<string, unknown>): { modo?: "troca" | undefined } => ({ modo: s["modo"] === "troca" ? "troca" : undefined }),
  head: () => ({ meta: [{ title: "Editar venda — MLI Gestão" }, { name: "description", content: "Editar, trocar ou devolver itens da venda." }] }),
  component: EditSalePage,
});

const SEM = "sem";
type Pay = { id: string; method: PaymentMethod; amountCents: number; installments: number | null };
type NewItem = { key: string; name: string; hint: string; isDevice: boolean; quantity: string; price: string; stock: number };
type Loaded = {
  version: string | null; code: string; date: string; clientId: string; clientName: string; seller: string; saleType: string; channel: string; delivery: string; note: string; paymentText: string;
  discountCents: number; tradeInCents: number; netReceivedCents: number; items: SavedItem[]; payments: Pay[]; cancelled: boolean;
};

function EditSalePage() {
  const { tipo, id } = Route.useParams();
  const { modo } = Route.useSearch();
  const { store } = useStore();
  const gestao = tipo === "gestao";
  const sale = useQuery({
    queryKey: ["sale-edit", store.id, tipo, id], gcTime: 0, staleTime: Infinity, refetchOnWindowFocus: false,
    queryFn: async (): Promise<Loaded> => {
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
          delivery: s.data.delivery_type ?? "", note: s.data.internal_note ?? "", paymentText: "", discountCents: toCents(s.data.discount), tradeInCents: toCents(s.data.trade_in_value), netReceivedCents, cancelled: s.data.status === "cancelada",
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
        version: h.edited_at, code: h.source_sale_id ?? "—", date: h.sold_on, clientId: h.client_id ?? "", clientName: h.client_name, seller: h.seller_name ?? "", saleType: h.lead_source ?? "", channel: h.channel ?? "", delivery: "", note: "",
        paymentText: h.payment_method ?? "", discountCents: toCents(h.discount), tradeInCents: 0, netReceivedCents: toCents(h.total), cancelled: false, payments: [],
        items: [...h.historical_sale_items].sort((a, b) => a.position - b.position).map((i) => ({ id: i.id, name: i.description, detail: "", quantity: i.quantity, priceCents: toCents(i.unit_price), isDevice: i.kind === "aparelho" })),
      };
    },
  });
  const options = useQuery({
    queryKey: ["sale-edit-options", store.id],
    queryFn: async () => {
      const [c, d, a, m, h, s] = await Promise.all([
        supabase.from("clients").select("id, name, whatsapp, document, email, address").eq("store_id", store.id).order("name"),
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
        sellers: usedOptions([...hist.map((x) => x.seller_name), ...(m.data ?? []).map((x) => x.mp_seller_name)], []), paymentTexts: usedOptions(hist.map((x) => x.payment_method), ["PIX", "DINHEIRO"]) };
    },
  });
  const error = sale.error ?? options.error;
  if (error) return <p role="alert" className="text-destructive">Não foi possível carregar a venda. <Link to="/app/vendas" className="underline">Voltar às vendas</Link></p>;
  if (!sale.data || !options.data) return <Skeleton className="h-96 rounded-xl" />;
  if (sale.data.cancelled) return <p>Venda cancelada não pode ser alterada. <Link to="/app/vendas" className="underline">Voltar às vendas</Link></p>;
  return <Editor key={`${id}-${modo ?? "editar"}-${sale.data.version}`} id={id} gestao={gestao} troca={modo === "troca"} loaded={sale.data} options={options.data} />;
}

type Options = {
  clients: Array<{ id: string; name: string; whatsapp: string | null; document: string | null; email: string | null; address: string | null }>;
  devices: Array<{ id: string; model: string; storage: string | null; color: string | null; imei1: string | null; imei2: string | null; serial_number: string | null; sale_price: number | null }>;
  products: Array<{ id: string; name: string; quantity: number; sale_price: number | null; category: string | null }>;
  members: Array<{ user_id: string | null; email: string | null; mp_seller_name: string | null }>;
  types: string[]; channels: string[]; sellers: string[]; paymentTexts: string[];
};
const asOptions = (list: string[], v: string) => (v && !list.some((x) => x === v) ? [v, ...list] : list).map((x) => ({ value: x, label: x }));

function Editor({ id, gestao, troca, loaded, options }: { id: string; gestao: boolean; troca: boolean; loaded: Loaded; options: Options }) {
  const { store, perms } = useStore();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [d, setD] = useState({ client: loaded.clientId || SEM, seller: loaded.seller, saleType: loaded.saleType, channel: loaded.channel, delivery: loaded.delivery, note: loaded.note, date: loaded.date, paymentText: loaded.paymentText });
  const set = (p: Partial<typeof d>) => setD((x) => ({ ...x, ...p }));
  const [clientEdit, setClientEdit] = useState<Options["clients"][number] | null>(null);
  // Quantidade que fica na venda (na troca, o que não foi marcado como devolvido).
  const [kept, setKept] = useState<Record<string, { quantity: string; price: string }>>(() => Object.fromEntries(loaded.items.map((i) => [i.id, { quantity: String(i.quantity), price: centsToInput(i.priceCents) || "0,00" }])));
  const [removed, setRemoved] = useState<string[]>([]);
  const [damaged, setDamaged] = useState<string[]>([]);
  const [returnTo, setReturnTo] = useState("disponivel");
  const [added, setAdded] = useState<NewItem[]>([]);
  const [discount, setDiscount] = useState<string | null>(null);
  const [payments, setPayments] = useState<Pay[]>(loaded.payments);
  const [newPays, setNewPays] = useState<Array<{ key: string; method: PaymentMethod; amount: string; installments: string }>>([]);
  const [refundMethod, setRefundMethod] = useState("pix");
  const [reason, setReason] = useState("");
  const canValues = gestao ? perms.cancelSales : true;

  const qty = (v: string) => (/^[1-9]\d{0,2}$/.test(v.trim()) ? Number(v) : null);
  // Na troca, a quantidade digitada é a DEVOLVIDA; na edição, a que fica.
  const [back, setBack] = useState<Record<string, string>>({});
  const keptQty = (i: SavedItem): number | null => {
    if (!troca) return removed.includes(i.id) ? 0 : qty(kept[i.id]!.quantity);
    if (!removed.includes(i.id)) return i.quantity;
    const r = i.quantity === 1 ? 1 : qty(back[i.id] ?? String(i.quantity));
    return r == null || r > i.quantity ? null : i.quantity - r;
  };
  const lines = loaded.items.map((i) => ({ item: i, quantity: keptQty(i), price: troca ? i.priceCents : parseBRLToCents(kept[i.id]!.price) }));
  const news = added.map((n) => ({ n, quantity: n.isDevice ? 1 : qty(n.quantity), price: parseBRLToCents(n.price) }));
  const originalGross = loaded.items.reduce((a, i) => a + i.priceCents * i.quantity, 0);
  const keptGross = lines.reduce((a, l) => a + (l.quantity ?? 0) * (l.price ?? 0), 0);
  const gross = keptGross + news.reduce((a, l) => a + (l.quantity ?? 0) * (l.price ?? 0), 0);
  const autoDiscount = troca ? keptDiscount(loaded.discountCents, originalGross, keptGross) : loaded.discountCents;
  const discountCents = discount == null ? autoDiscount : discount.trim() ? parseBRLToCents(discount) : 0;
  const total = gross - (discountCents ?? 0);
  const addedPay = newPays.reduce((a, p) => a + (parseBRLToCents(p.amount) ?? 0), 0);
  const removedPay = loaded.payments.filter((p) => !payments.some((x) => x.id === p.id)).reduce((a, p) => a + p.amountCents, 0);
  const difference = exchangeDifference(total, loaded.tradeInCents, loaded.netReceivedCents);
  const balance = difference + removedPay - addedPay;
  const itemsChanged = news.length > 0 || lines.some((l) => l.quantity !== l.item.quantity || l.price !== l.item.priceCents);
  const paysChanged = removedPay > 0 || newPays.length > 0;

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
    if (lines.some((l) => l.price == null) || news.some((l) => l.price == null)) return fail("Informe o valor de cada item (0,00 para brinde).");
    if (gestao && news.some((l) => l.n.isDevice && !l.price)) return fail("Aparelho precisa de valor.");
    if (news.some((l) => (l.quantity ?? 0) > l.n.stock)) return fail("Quantidade acima do saldo do estoque.");
    if (discountCents == null || discountCents > gross) return fail("Desconto inválido.");
    if (!lines.some((l) => l.quantity) && !news.length) return fail("Todos os itens saíram. Para desfazer a venda inteira, use Cancelar a venda.");
    if (newPays.some((p) => !parseBRLToCents(p.amount))) return fail("Informe o valor de cada pagamento.");
    if (troca && !removed.length) return fail("Marque o que o cliente está devolvendo.");
    if (troca && !reason.trim()) return fail("Informe o motivo da troca ou devolução.");
    if (gestao && !troca && balance < 0) return fail("Pagamentos e troca passam do total. Ajuste os pagamentos ou use Devolução/Troca.");
    if (gestao && troca && difference > 0 && balance < 0) return fail("O pagamento informado passa da diferença.");
    if (!gestao && !d.date) return fail("Informe a data da venda.");
    const data: Record<string, unknown> = { version: loaded.version };
    if (itemsChanged || troca) {
      data["items"] = [
        ...lines.filter((l) => l.quantity).map((l) => ({ id: l.item.id, quantity: l.quantity, price: centsToDecimal(l.price!) })),
        ...news.map((l) => ({ [l.n.isDevice ? "device_id" : "accessory_id"]: l.n.key.slice(2), quantity: l.quantity, price: centsToDecimal(l.price!) })),
      ];
      data["damaged"] = damaged.filter((x) => removed.includes(x));
      data["return_to"] = returnTo;
    }
    if (discountCents !== loaded.discountCents) data["discount"] = centsToDecimal(discountCents);
    const pays = newPays.map((p) => ({ method: p.method, amount: centsToDecimal(parseBRLToCents(p.amount)!), installments: p.installments || null }));
    if (troca) {
      data["reason"] = reason;
      if (gestao && difference > 0 && pays.length) data["add_payments"] = pays;
      if (gestao && difference < 0) data["refund"] = { amount: centsToDecimal(-difference), method: refundMethod };
    } else {
      Object.assign(data, { client_id: d.client === SEM ? "" : d.client, channel: d.channel });
      if (gestao) {
        Object.assign(data, { seller_id: d.seller, sale_type: d.saleType, delivery_type: d.delivery, internal_note: d.note });
        if (paysChanged) data["payments"] = [...payments.map((p) => ({ id: p.id })), ...pays];
      } else Object.assign(data, { seller_name: d.seller, lead_source: d.saleType, sold_on: d.date, payment_method: d.paymentText });
    }
    setBusy(true);
    const mode = troca ? "troca" : "edicao";
    const res = gestao ? await supabase.rpc("sale_edit", { _sale_id: id, _data: data as Json, _mode: mode }) : await supabase.rpc("historical_sale_edit", { _id: id, _data: data as Json, _mode: mode });
    setBusy(false);
    if (res.error) return fail(res.error.message);
    toast.success(troca ? "Troca/devolução registrada." : "Venda atualizada.");
    for (const w of (res.data as { warnings?: string[] } | null)?.warnings ?? []) toast.warning(w, { duration: 12_000 });
    void qc.invalidateQueries();
    void (gestao ? navigate({ to: "/app/vendas/$id", params: { id } }) : navigate({ to: "/app/vendas/historico/$id", params: { id } }));
    return;
  }

  const clientName = options.clients.find((c) => c.id === d.client)?.name ?? loaded.clientName;
  return (
    <div className="mx-auto max-w-5xl space-y-4 pb-24">
      <Link to="/app/vendas" className="inline-flex items-center text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="mr-1 h-4 w-4" />Vendas</Link>
      <div>
        <h1 className="text-2xl font-semibold">{troca ? "Troca de produtos" : "Editar venda"} · {loaded.code}</h1>
        <p className="text-sm text-muted-foreground">{clientName || "Cliente não identificado"}</p>
      </div>
      {!gestao && <p className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">Esta venda veio do Mercado Phone. O que você mudar aqui vale só no Gestão MLI: <strong>lá continua como está</strong>.</p>}

      {!troca && (
        <Card title="Dados da venda">
          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Cliente" id="cliente">
              <div className="flex gap-2">
                <div className="min-w-0 flex-1"><SearchSelect id="cliente" value={d.client} onChange={(client) => set({ client })} options={[{ value: SEM, label: loaded.clientName && !loaded.clientId ? `${loaded.clientName} (sem cadastro)` : "Sem cliente / avulso" }, ...options.clients.map((c) => ({ value: c.id, label: c.name, ...(c.whatsapp ? { hint: c.whatsapp, search: c.whatsapp.replace(/\D/g, "") } : {}) }))]} /></div>
                <Button type="button" variant="outline" size="icon" className="shrink-0" aria-label="Editar dados do cliente" disabled={d.client === SEM} onClick={() => setClientEdit(options.clients.find((c) => c.id === d.client) ?? null)}><Pencil className="h-4 w-4" /></Button>
              </div>
            </Field>
            <Field label="Vendedor" id="vendedor">{gestao
              ? <SearchSelect id="vendedor" value={d.seller} onChange={(seller) => set({ seller })} options={options.members.filter((m) => m.user_id).map((m) => ({ value: m.user_id!, label: m.mp_seller_name || m.email || "Sem nome" }))} />
              : <SearchSelect id="vendedor" value={d.seller} onChange={(seller) => set({ seller })} onCreate={(seller) => set({ seller })} options={asOptions(options.sellers, d.seller)} />}</Field>
            <Field label="Tipo de venda" id="tipo"><SearchSelect id="tipo" value={d.saleType} onChange={(saleType) => set({ saleType })} onCreate={(saleType) => set({ saleType })} options={asOptions(options.types, d.saleType)} /></Field>
            <Field label="Data da venda" id="data">{gestao ? <Input id="data" value={loaded.date} disabled /> : <Input id="data" type="date" max={todayISO()} value={d.date} onChange={(e) => set({ date: e.target.value })} />}</Field>
            <Field label="Canal" id="canal"><SearchSelect id="canal" value={d.channel} onChange={(channel) => set({ channel })} onCreate={(channel) => set({ channel })} options={asOptions(options.channels, d.channel)} /></Field>
            {gestao ? <Field label="Tipo de entrega" id="entrega"><SearchSelect id="entrega" value={d.delivery} onChange={(delivery) => set({ delivery })} onCreate={(delivery) => set({ delivery })} options={asOptions(DELIVERY_OPTIONS, d.delivery)} /></Field>
              : <Field label="Forma de pagamento" id="forma"><SearchSelect id="forma" value={d.paymentText} onChange={(paymentText) => set({ paymentText })} onCreate={(paymentText) => set({ paymentText })} options={asOptions(options.paymentTexts, d.paymentText)} /></Field>}
            {gestao && <Field label="Observação interna" id="obs" className="md:col-span-3"><Textarea id="obs" maxLength={2000} value={d.note} onChange={(e) => set({ note: e.target.value })} /></Field>}
          </div>
        </Card>
      )}

      <Card title={troca ? "Produtos para devolução" : "Itens da venda"} hint={troca ? "Marque os itens que o cliente está devolvendo." : canValues ? undefined : "Alterar itens e valores exige a permissão de cancelar vendas."}>
        <ul className="divide-y">
          {loaded.items.map((i) => {
            const out = removed.includes(i.id);
            const toggle = () => setRemoved((l) => (out ? l.filter((x) => x !== i.id) : [...l, i.id]));
            return (
              <li key={i.id} className="flex flex-wrap items-end gap-3 py-3">
                {troca && <Checkbox className="mb-2" checked={out} onCheckedChange={toggle} aria-label={`Devolver ${i.name}`} />}
                <div className="min-w-52 flex-1"><p className={`break-words text-sm font-medium ${out && !troca ? "line-through opacity-60" : ""}`}>{i.name}{i.priceCents === 0 && <Badge variant="secondary" className="ml-2">Brinde</Badge>}</p><p className="text-xs text-muted-foreground">{[i.detail, troca && `${i.quantity} × ${formatCents(i.priceCents)}`].filter(Boolean).join(" · ")}</p></div>
                {troca ? out && <>
                  {i.quantity > 1 && <Field label="Qtd. devolvida" id={`q-${i.id}`} className="w-28"><Input id={`q-${i.id}`} inputMode="numeric" value={back[i.id] ?? String(i.quantity)} onChange={(e) => setBack((b) => ({ ...b, [i.id]: e.target.value }))} /></Field>}
                  <label className="mb-2 flex items-center gap-2 text-sm"><Checkbox checked={damaged.includes(i.id)} onCheckedChange={(v) => setDamaged((l) => (v ? [...l, i.id] : l.filter((x) => x !== i.id)))} />Danificado</label>
                </> : <>
                  {!i.isDevice && <Field label="Quantidade" id={`q-${i.id}`} className="w-24"><Input id={`q-${i.id}`} inputMode="numeric" disabled={out || !canValues} value={kept[i.id]!.quantity} onChange={(e) => setKept((k) => ({ ...k, [i.id]: { ...k[i.id]!, quantity: e.target.value } }))} /></Field>}
                  <Field label="Valor unitário (R$)" id={`v-${i.id}`} className="w-36"><Input id={`v-${i.id}`} inputMode="decimal" disabled={out || !canValues} value={kept[i.id]!.price} onChange={(e) => setKept((k) => ({ ...k, [i.id]: { ...k[i.id]!, price: e.target.value } }))} /></Field>
                  <Button type="button" variant="ghost" size={out ? "sm" : "icon"} disabled={!canValues} aria-label={out ? `Manter ${i.name}` : `Retirar ${i.name}`} onClick={toggle}>{out ? "Desfazer" : <Trash2 className="h-4 w-4" />}</Button>
                </>}
              </li>
            );
          })}
        </ul>
        {(troca || removed.length > 0) && <Field label="Destino dos aparelhos devolvidos" id="destino" className="mt-3 max-w-xs"><Select value={returnTo} onValueChange={setReturnTo}><SelectTrigger id="destino"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="disponivel">Disponível para venda</SelectItem><SelectItem value="em_assistencia">Assistência</SelectItem></SelectContent></Select></Field>}
        {troca && <p className="mt-2 text-xs text-muted-foreground">Danificado: aparelho vai para a assistência; acessório não volta ao saldo.</p>}
      </Card>

      {canValues && <Card title={troca ? "Produtos novos" : "Adicionar produto"} hint={troca ? "O que o cliente leva no lugar dos devolvidos. Deixe vazio se for só devolução." : undefined}>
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
      </Card>}

      {gestao && canValues && (!troca || difference > 0) && <Card title={troca ? "Pagamento da diferença" : "Pagamentos"} hint={troca ? undefined : "Retirar um pagamento estorna o lançamento dele no Financeiro."}>
        {!troca && <ul className="divide-y text-sm">{loaded.payments.map((p) => { const out = !payments.some((x) => x.id === p.id); return <li key={p.id} className="flex items-center gap-3 py-2"><span className={`flex-1 ${out ? "line-through opacity-60" : ""}`}>{PAYMENT_LABEL[p.method]}{p.installments ? ` · ${p.installments}x` : ""} · {formatCents(p.amountCents)}</span><Button type="button" variant="ghost" size={out ? "sm" : "icon"} aria-label={out ? "Manter pagamento" : "Retirar pagamento"} onClick={() => setPayments((l) => (out ? [...l, p] : l.filter((x) => x.id !== p.id)))}>{out ? "Desfazer" : <Trash2 className="h-4 w-4" />}</Button></li>; })}</ul>}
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

      {troca && <Card title="Motivo e acerto">
        <Field label="Motivo" id="motivo"><Textarea id="motivo" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {gestao && difference < 0 && <Field label={`Devolver ${formatCents(-difference)} ao cliente por`} id="reembolso" className="mt-3 max-w-xs"><Select value={refundMethod} onValueChange={setRefundMethod}><SelectTrigger id="reembolso"><SelectValue /></SelectTrigger><SelectContent>{(["pix", "dinheiro", "cartao_credito", "cartao_debito", "outro"] as const).map((m) => <SelectItem key={m} value={m}>{PAYMENT_LABEL[m]}</SelectItem>)}</SelectContent></Select><p className="text-xs text-muted-foreground">Ao salvar, a saída é registrada no Caixa. O dinheiro você devolve ao cliente.</p></Field>}
        {!gestao && difference !== 0 && <p className="mt-3 text-sm">{difference > 0 ? `Diferença a receber do cliente: ${formatCents(difference)}` : `A devolver ao cliente: ${formatCents(-difference)}`}. Venda do Mercado Phone não entra no caixa do Gestão: acerte o valor e registre por lá.</p>}
      </Card>}

      <div className="sticky bottom-20 z-10 flex flex-wrap items-end justify-between gap-3 rounded-xl border bg-card p-4 shadow-lg md:bottom-4">
        <Field label="Desconto (R$)" id="desconto" className="w-32"><Input id="desconto" inputMode="decimal" disabled={!canValues} value={discount ?? (autoDiscount ? centsToInput(autoDiscount) : "")} onChange={(e) => setDiscount(e.target.value)} /></Field>
        <div className="text-sm"><p>Total: <strong className="text-lg">{formatCents(total)}</strong></p>{gestao && <p className={balance ? "text-warning-foreground" : "text-muted-foreground"}>{balance < 0 ? `${troca && !newPays.length ? "A devolver" : "Pago a mais"}: ${formatCents(-balance)}` : `Saldo: ${formatCents(balance)}`}</p>}</div>
        <Button className="bg-success text-success-foreground hover:bg-success/90" disabled={busy} onClick={() => void save()}>{busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Check className="mr-1 h-4 w-4" />}{troca ? "Finalizar troca" : "Salvar venda"}</Button>
      </div>
      {clientEdit && <ClientDialog client={clientEdit} storeId={store.id} onClose={() => setClientEdit(null)} />}
    </div>
  );
}

function ClientDialog({ client, storeId, onClose }: { client: Options["clients"][number]; storeId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [c, setC] = useState({ name: client.name, whatsapp: client.whatsapp ?? "", document: client.document ?? "", email: client.email ?? "", address: client.address ?? "" });
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!c.name.trim()) { toast.error("Informe o nome do cliente."); return; }
    const v = (s: string) => s.trim() || null;
    setBusy(true);
    const { data, error } = await supabase.from("clients").update({ name: c.name.trim(), whatsapp: v(c.whatsapp), document: v(c.document), email: v(c.email), address: v(c.address) }).eq("id", client.id).eq("store_id", storeId).select("id");
    setBusy(false);
    if (error || !data?.length) { toast.error("Não foi possível salvar o cliente."); return; }
    toast.success("Cliente atualizado. Salve a venda para o recibo sair com os dados novos.");
    void qc.invalidateQueries({ queryKey: ["sale-edit-options"] });
    void qc.invalidateQueries({ queryKey: ["clients"] });
    onClose();
  }
  const f = (k: keyof typeof c, label: string) => <Field label={label} id={`cli-${k}`}><Input id={`cli-${k}`} value={c[k]} maxLength={200} onChange={(e) => setC((x) => ({ ...x, [k]: e.target.value }))} /></Field>;
  return <Dialog open onOpenChange={(v) => !v && !busy && onClose()}><DialogContent><DialogHeader><DialogTitle>Editar cliente</DialogTitle></DialogHeader><div className="grid gap-3">{f("name", "Nome")}{f("whatsapp", "WhatsApp")}{f("document", "CPF/CNPJ")}{f("email", "E-mail")}{f("address", "Endereço")}</div><DialogFooter><Button variant="outline" onClick={onClose} disabled={busy}>Voltar</Button><Button disabled={busy} onClick={() => void save()}>Salvar cliente</Button></DialogFooter></DialogContent></Dialog>;
}

function Card({ title, hint, children }: { title: string; hint?: string | undefined; children: ReactNode }) {
  return <section className="rounded-xl border bg-card"><div className="border-b px-4 py-3"><h2 className="font-semibold">{title}</h2>{hint && <p className="text-xs text-muted-foreground">{hint}</p>}</div><div className="p-4">{children}</div></section>;
}
function Field({ label, id, className, children }: { label: string; id: string; className?: string; children: ReactNode }) {
  return <div className={`min-w-0 space-y-1.5 ${className ?? ""}`}><Label htmlFor={id}>{label}</Label>{children}</div>;
}
