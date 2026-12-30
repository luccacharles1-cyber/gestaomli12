import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ArrowLeft, Calculator, Check, ChevronDown, CreditCard, Eraser, Gift, Loader2, Pencil, Plus, Scale, ShoppingCart, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { normalizeImei, validateImeiPair } from "@/lib/imei";
import { centsToDecimal, centsToInput, formatCents, parseBRLToCents, toCents } from "@/lib/money";
import { PAYMENT_LABEL, saleTotals, validateSaleTotals, type PaymentMethod } from "@/lib/sales";
import type { Database } from "@/integrations/supabase/types";
import { validateProductQuantity } from "@/lib/sales";
import { DELIVERY_OPTIONS, channelOptions, distributeDiscount, internalNote, percentOf, saleTypeOptions } from "@/lib/sale-form";
import { formatDateTime } from "@/lib/format";
import { SearchSelect } from "@/components/app/SearchSelect";
import { STATUS_LABEL, STORAGE_OPTIONS, type Device } from "@/lib/devices";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useServerFn } from "@tanstack/react-start";
import { mercadoPhoneCheckDevices, mercadoPhoneStatus, mercadoPhoneSyncSale } from "@/lib/mercado-phone.functions";

export const Route = createFileRoute("/_authenticated/app/vendas_/nova")({
  validateSearch: (s: Record<string, unknown>): { device?: string | undefined; reserva?: string | undefined } => ({ device: typeof s["device"] === "string" ? s["device"] : undefined, reserva: typeof s["reserva"] === "string" ? s["reserva"] : undefined }),
  head: () => ({ meta: [{ title: "Nova venda — MLI Gestão" }, { name: "description", content: "Registrar venda com troca e pagamentos combinados." }, { property: "og:title", content: "Nova venda — MLI Gestão" }, { property: "og:description", content: "Registrar venda com troca e pagamentos combinados." },{property:"og:type",content:"website"},{name:"twitter:card",content:"summary"}] }),
  component: NovaVenda,
});

type Client = { id: string; name: string; whatsapp: string | null };
type Product = Database["public"]["Tables"]["accessories"]["Row"];
/** Linha da venda: aparelho (sempre 1 unidade) ou produto por quantidade. Desconto da linha inteira, em centavos. */
type Line = { quantity: number; priceCents: number; discountCents: number } & ({ kind: "device"; device: Device } | { kind: "product"; product: Product });
type Payment = { method: PaymentMethod; amountCents: number; installments: string; details: string };

const lineId = (l: Line) => (l.kind === "device" ? `d:${l.device.id}` : `p:${l.product.id}`);
const lineName = (l: Line) => (l.kind === "device" ? [l.device.model, l.device.storage].filter(Boolean).join(" ") : l.product.name);
const deviceDetail = (d: Device) => [d.color, d.imei1 ? `IMEI ${d.imei1}` : d.serial_number ? `Série ${d.serial_number}` : null, d.battery_health ? `Bateria ${d.battery_health}%` : null, STATUS_LABEL[d.status]].filter(Boolean).join(" · ");
const AVULSO = "avulso";
const NOVO = "novo";
const APARELHO = "aparelho";
const EMPTY_ITEM = { id: "", quantity: "1", price: "", discount: "" };
const EMPTY_PAYMENT = { method: "", amount: "", installments: "", details: "" };

function NovaVenda() {
  const { store, perms, member } = useStore();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { device: preselect, reserva: reservationId } = Route.useSearch();
  // Idempotency token: generated once per form mount; the server returns the
  // original sale if the same token is submitted twice (double click / retry).
  const [clientToken] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  // Mercado Phone: confere os aparelhos antes de finalizar e sincroniza a venda depois (sem mudar o PDV).
  const mpStatusFn = useServerFn(mercadoPhoneStatus);
  const mpCheckFn = useServerFn(mercadoPhoneCheckDevices);
  const mpSyncFn = useServerFn(mercadoPhoneSyncSale);
  const { data: mp } = useQuery({ queryKey: ["mercado-phone-status", store.id], staleTime: 300_000, retry: false, queryFn: () => mpStatusFn({ data: { storeId: store.id } }) });
  const [mpWarning, setMpWarning] = useState<{ key: string; lines: string[] } | null>(null);

  // Cliente: "" = não escolhido, AVULSO = sem cliente, NOVO = cadastrado ao finalizar, senão o id do cadastro.
  const [client, setClient] = useState("");
  const clientId = client === AVULSO || client === NOVO ? "" : client;
  const [newClient, setNewClient] = useState({ name: "", whatsapp: "" });
  const [clientDialog, setClientDialog] = useState<{ name: string; whatsapp: string } | null>(null);

  const [sellerId, setSellerId] = useState(member.user_id);
  const [saleType, setSaleType] = useState("");
  const [delivery, setDelivery] = useState("");
  const [channel, setChannel] = useState("");
  const [notes, setNotes] = useState("");
  const [privateNote, setPrivateNote] = useState("");
  const [openedAt] = useState(() => new Date().toISOString());

  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState(EMPTY_ITEM);
  const [totalDiscount, setTotalDiscount] = useState("");

  const [hasTradeIn, setHasTradeIn] = useState(false);
  const [trade, setTrade] = useState({
    model: "", storage: "", color: "", imei1: "", imei2: "", serial_number: "",
    condition: "seminovo", conservation: "", battery_health: "", defects: "", value: "",
  });

  const [evaluationId, setEvaluationId] = useState("");
  const [imeiError,setImeiError]=useState<string|null>(null);
  function pickEvaluation(id: string) {
    const e = data?.evaluations.find((x) => x.id === id);
    if (!e) return;
    setEvaluationId(id);
    setTrade((t) => ({ ...t, model: e.model, storage: e.storage, value: centsToInput(toCents(e.offered_value)) }));
  }

  const [payments, setPayments] = useState<Payment[]>([]);
  const [payDraft, setPayDraft] = useState(EMPTY_PAYMENT);
  const [changeOpen, setChangeOpen] = useState(false);
  const [cashGiven, setCashGiven] = useState("");

  const { data, error: searchError } = useQuery({
    queryKey: ["sale-form-data", store.id],
    queryFn: async () => {
      const [c, d, ev, a, m, h, sl] = await Promise.all([
        supabase.from("clients").select("id, name, whatsapp").eq("store_id", store.id).order("name"),
        supabase.from("devices").select("*").eq("store_id", store.id).in("status", ["disponivel", "reservado"]).is("archived_at", null).order("model"),
        supabase.from("evaluations").select("id, model, storage, offered_value, client_id").eq("store_id", store.id).is("sale_id", null).eq("archived", false).neq("status", "utilizada").order("created_at", { ascending: false }),
        supabase.from("accessories").select("*").eq("store_id", store.id).eq("archived",false).gt("quantity", 0).order("name"),
        supabase.from("store_members").select("user_id, email, mp_seller_name, deactivated_at").eq("store_id", store.id).order("created_at"),
        supabase.from("historical_sales").select("lead_source, channel").eq("store_id", store.id).order("sold_on", { ascending: false }).limit(500),
        supabase.from("sales").select("sale_type, channel").eq("store_id", store.id).order("created_at", { ascending: false }).limit(500),
      ]);
      if (a.error) throw a.error;
      if (ev.error) throw ev.error;
      if (c.error) throw c.error;
      if (d.error) throw d.error;
      if (m.error) throw m.error;
      return { clients: (c.data ?? []) as Client[], devices: (d.data ?? []) as Device[], evaluations: ev.data ?? [], products: a.data ?? [],
        sellers: (m.data ?? []).filter((x) => !x.deactivated_at),
        saleTypes: saleTypeOptions([...(sl.data ?? []).map((x) => x.sale_type), ...(h.data ?? []).map((x) => x.lead_source)]),
        channels: channelOptions([...(sl.data ?? []).map((x) => x.channel), ...(h.data ?? []).map((x) => x.channel)]),
      };
    },
  });
  const clientEvaluations = (data?.evaluations ?? []).filter((e) => clientId && e.client_id === clientId);

  // Venda a partir de uma reserva (?reserva=<id>): aparelho pelo valor da reserva, pagamentos já feitos entram como pagos.
  const { data: reservation, error: reservationError } = useQuery({
    queryKey: ["sale-reservation", reservationId], enabled: !!reservationId,
    queryFn: async () => {
      const [r, p] = await Promise.all([
        supabase.from("device_reservations").select("*, devices(*)").eq("id", reservationId!).eq("store_id", store.id).maybeSingle(),
        supabase.from("reservation_payments").select("id,amount,method,installments,paid_on,is_deposit").eq("reservation_id", reservationId!).eq("status", "valido").is("sale_id", null).order("created_at"),
      ]);
      if (r.error) throw r.error;
      if (!r.data) throw new Error("Reserva não encontrada.");
      return { res: r.data, payments: p.data ?? [] };
    },
  });
  const reservedPaidCents = (reservation?.payments ?? []).reduce((sum, p) => sum + toCents(p.amount), 0);
  const reservedDeviceId = reservation?.res.device_id ?? null;
  const [reservationApplied, setReservationApplied] = useState(false);
  if (!reservationApplied && reservation?.res.devices) {
    setLines([{ kind: "device", device: reservation.res.devices as Device, quantity: 1, priceCents: toCents(reservation.res.total_amount), discountCents: 0 }]);
    if (reservation.res.client_id) setClient(reservation.res.client_id);
    setReservationApplied(true);
  }

  // Preselect device coming from the stock page (?device=<id>)
  const [preselected, setPreselected] = useState(false);
  if (!preselected && preselect && data?.devices) {
    const dev = data.devices.find((d) => d.id === preselect);
    if (dev) setDraft({ ...EMPTY_ITEM, id: `d:${dev.id}`, price: dev.sale_price != null ? centsToInput(toCents(dev.sale_price)) : "" });
    setPreselected(true);
  }

  const chosen = new Set(lines.map(lineId));
  const itemOptions = [
    ...(data?.devices ?? []).map((d) => ({ value: `d:${d.id}`, label: [d.model, d.storage].filter(Boolean).join(" "), hint: `${deviceDetail(d)} · ${d.sale_price != null ? formatCents(toCents(d.sale_price)) : "Preço pendente"}`, search: [d.imei1, d.imei2, d.serial_number, d.internal_code].filter(Boolean).join(" ") })),
    ...(data?.products ?? []).map((p) => ({ value: `p:${p.id}`, label: p.name, hint: `Saldo ${p.quantity} · ${p.sale_price != null ? formatCents(toCents(p.sale_price)) : "Preço pendente"}`, search: [p.sku, p.category, p.description].filter(Boolean).join(" ") })),
  ].filter((o) => !chosen.has(o.value));
  const draftDevice = draft.id.startsWith("d:");

  const grossCents = lines.map((l) => l.priceCents * l.quantity);
  const discountCents = lines.reduce((sum, l) => sum + l.discountCents, 0);
  const tradeCents = hasTradeIn ? (parseBRLToCents(trade.value) ?? 0) : 0;
  const totals = saleTotals(grossCents, discountCents, tradeCents, [reservedPaidCents, ...payments.map((p) => p.amountCents)]);
  const deviceIds = lines.flatMap((l) => (l.kind === "device" ? [l.device.id] : []));
  const mpKey = [...deviceIds].sort().join(",");
  const mpPending = !!mpWarning && mpWarning.key === mpKey;
  const sellerOptions = (data?.sellers ?? []).map((m) => ({ value: m.user_id, label: m.mp_seller_name || m.email || "Sem nome", ...(m.mp_seller_name && m.email ? { hint: m.email } : {}) }));
  const withValue = (list: string[], v: string) => (v && !list.includes(v) ? [v, ...list] : list).map((x) => ({ value: x, label: x }));
  const clientOptions = [
    { value: AVULSO, label: "Sem cliente / avulso" },
    ...(newClient.name ? [{ value: NOVO, label: `${newClient.name} (novo)`, ...(newClient.whatsapp ? { hint: newClient.whatsapp } : {}) }] : []),
    ...(data?.clients ?? []).map((c) => ({ value: c.id, label: c.name, ...(c.whatsapp ? { hint: c.whatsapp, search: c.whatsapp.replace(/\D/g, "") } : {}) })),
  ];

  function pickItem(id: string) {
    const price = id.startsWith("d:") ? data?.devices.find((d) => `d:${d.id}` === id)?.sale_price : data?.products.find((p) => `p:${p.id}` === id)?.sale_price;
    setDraft({ ...EMPTY_ITEM, id, price: price != null ? centsToInput(toCents(price)) : "" });
  }

  function addItem() {
    const device = data?.devices.find((d) => `d:${d.id}` === draft.id);
    const product = data?.products.find((p) => `p:${p.id}` === draft.id);
    if (!device && !product) { toast.error("Selecione o produto."); return; }
    const quantity = device ? 1 : Number(draft.quantity);
    const qtyError = product ? validateProductQuantity(quantity, product.quantity) : null;
    if (qtyError) { toast.error(qtyError); return; }
    const priceCents = parseBRLToCents(draft.price);
    if (priceCents == null || (device && priceCents <= 0)) { toast.error(product ? "Informe o valor unitário (0,00 para brinde)." : "Informe o valor unitário."); return; }
    if (product && !priceCents && toCents(product.sale_price) > 0 && !perms.giveDiscounts) { toast.error("Você não tem permissão para dar este produto como brinde."); return; }
    const lineDiscount = draft.discount.trim() ? parseBRLToCents(draft.discount) : 0;
    if (lineDiscount == null) { toast.error("Desconto inválido."); return; }
    if (lineDiscount > priceCents * quantity) { toast.error("O desconto não pode ser maior que o valor do item."); return; }
    const base = { quantity, priceCents, discountCents: lineDiscount };
    setLines((prev) => [...prev, device ? { kind: "device", device, ...base } : { kind: "product", product: product!, ...base }]);
    setDraft(EMPTY_ITEM);
  }

  function editLine(l: Line) {
    if (draft.id) { toast.error("Adicione ou limpe o produto que está no formulário antes de editar outro."); return; }
    setLines((prev) => prev.filter((x) => lineId(x) !== lineId(l)));
    setDraft({ id: lineId(l), quantity: String(l.quantity), price: centsToInput(l.priceCents), discount: l.discountCents ? centsToInput(l.discountCents) : "" });
  }

  /** O desconto do campo pode ser digitado como percentual do valor do item. */
  function draftDiscountPercent() {
    const base = (parseBRLToCents(draft.price) ?? 0) * (draftDevice ? 1 : Number(draft.quantity) || 0);
    const cents = percentOf(draft.discount, base);
    if (cents == null || base <= 0) { toast.error("Informe o valor do item e um percentual de 0 a 100."); return; }
    setDraft({ ...draft, discount: centsToInput(cents) });
  }

  function applyTotalDiscount(percent: boolean) {
    const total = grossCents.reduce((a, b) => a + b, 0);
    const cents = percent ? percentOf(totalDiscount, total) : parseBRLToCents(totalDiscount);
    if (cents == null) { toast.error(percent ? "Informe um percentual de 0 a 100." : "Informe o desconto em reais."); return; }
    if (cents > total) { toast.error("O desconto não pode ser maior que o total."); return; }
    const parts = distributeDiscount(grossCents, cents);
    setLines((prev) => prev.map((l, i) => ({ ...l, discountCents: parts[i] ?? 0 })));
    setTotalDiscount("");
  }

  function pickMethod(method: string) {
    if (method === APARELHO) {
      setHasTradeIn(true); setPayDraft(EMPTY_PAYMENT);
      setTimeout(() => document.getElementById("aparelho-entrada")?.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
      return;
    }
    setPayDraft((p) => ({ ...p, method, amount: p.amount.trim() ? p.amount : totals.balanceCents > 0 ? centsToInput(totals.balanceCents) : "", installments: hasInstallments(method) ? p.installments || "1" : "" }));
  }

  function addPayment() {
    if (!payDraft.method) { toast.error("Selecione a forma de pagamento."); return; }
    const amountCents = parseBRLToCents(payDraft.amount) ?? 0;
    if (amountCents <= 0) { toast.error("Informe o valor do pagamento."); return; }
    setPayments((p) => [...p, { method: payDraft.method as PaymentMethod, amountCents, installments: payDraft.installments, details: payDraft.details }]);
    setPayDraft(EMPTY_PAYMENT);
  }

  async function submit() {
    if (busy) return;
    if (!client) { toast.error("Selecione o cliente ou “Sem cliente / avulso”."); return; }
    if (!saleType) { toast.error("Selecione o tipo de venda."); return; }
    if (draft.id) { toast.error("Clique em “Adicionar produto” para incluir o item selecionado, ou limpe o campo."); return; }
    if (payDraft.method) { toast.error("Clique em “Adicionar pagamento” para incluir o pagamento, ou limpe o campo."); return; }
    const err = validateSaleTotals(totals);
    if (err) { toast.error(err); return; }
    if (totals.discountCents > 0 && !perms.giveDiscounts) { toast.error("Você não tem permissão para conceder desconto."); return; }

    // Mercado Phone: aparelho precisa existir (pelo IMEI) e ter saldo lá. Se não, avisa e pede confirmação.
    if (mp?.connected && deviceIds.length && mpWarning?.key !== mpKey) {
      setBusy(true);
      try {
        const chk = await mpCheckFn({ data: { storeId: store.id, deviceIds } });
        const lines = chk.error ? [chk.error] : chk.results.filter((r) => !r.ok).map((r) => `${r.label}: ${r.problem}.`);
        if (lines.length) { setMpWarning({ key: mpKey, lines }); setBusy(false); return; }
      } catch (e) {
        setMpWarning({ key: mpKey, lines: [e instanceof Error ? e.message : "Não foi possível conferir o Mercado Phone."] }); setBusy(false); return;
      }
      setBusy(false);
    }

    let finalClientId = clientId || null;

    if (hasTradeIn) {
      const imei1 = normalizeImei(trade.imei1);
      const imei2 = normalizeImei(trade.imei2);
      const imeiErr = validateImeiPair(imei1, imei2);
      if (imeiErr) { setImeiError(imeiErr); return; }
      setImeiError(null);
      
      if (!trade.model.trim()) { toast.error("Informe o modelo do usado."); return; }
      if ((parseBRLToCents(trade.value) ?? 0) <= 0) { toast.error("Informe o valor acordado do usado."); return; }
      if (client === AVULSO) { toast.error("Venda com usado na troca exige cliente identificado."); return; }
    }

    setBusy(true);
    try {
      if (client === NOVO) {
        const { data: c, error } = await supabase
          .from("clients")
          .insert({ store_id: store.id, name: newClient.name.trim(), whatsapp: newClient.whatsapp.trim() || null })
          .select("id")
          .single();
        if (error) throw error;
        finalClientId = c.id;
        // Se a venda falhar agora, a nova tentativa usa este cadastro em vez de criar outro.
        await qc.invalidateQueries({ queryKey: ["sale-form-data", store.id] });
        setClient(c.id); setNewClient({ name: "", whatsapp: "" });
      }

      const battery = trade.battery_health ? Number(trade.battery_health) : null;
      const saleArgs = {
        _evaluation_id: (hasTradeIn && evaluationId ? evaluationId : null) as unknown as string,
        _store_id: store.id,
        _client_id: finalClientId as string,
        _items: lines.map((l) => l.kind === "device" ? { device_id: l.device.id, price: centsToDecimal(l.priceCents) } : { accessory_id: l.product.id, quantity: l.quantity, price: centsToDecimal(l.priceCents) }),
        _discount: totals.discountCents / 100,
        _payments: payments.map((p) => ({ method: p.method, amount: centsToDecimal(p.amountCents), installments: p.installments ? Number(p.installments) : null })),
        _trade_in: hasTradeIn
          ? {
              model: trade.model.trim(),
              storage: trade.storage || null,
              color: trade.color || null,
              imei1: normalizeImei(trade.imei1),
              imei2: normalizeImei(trade.imei2),
              serial_number: trade.serial_number || null,
              condition: trade.condition,
              conservation: trade.conservation || null,
              battery_health: battery,
              defects: trade.defects || null,
              agreed_value: centsToDecimal((parseBRLToCents(trade.value) ?? 0)),
            }
          : null,
        _notes: (notes.trim() || null) as string,
        _client_token: clientToken,
        _details: {
          seller_id: sellerId, sale_type: saleType, delivery_type: delivery, channel,
          internal_note: internalNote(privateNote, payments.map((p) => ({ label: PAYMENT_LABEL[p.method], details: p.details }))),
        },
        ...(reservationId ? { _reservation_id: reservationId } : {}),
      };
      const { data: saleId, error } = await supabase.rpc("complete_sale_form", saleArgs);
      if (error) throw error;
      // Sincroniza com o Mercado Phone sem bloquear o PDV; a situação aparece na página da venda.
      if (mp?.connected) mpSyncFn({ data: { storeId: store.id, saleId: saleId as string } }).catch(() => {}).finally(() => qc.invalidateQueries({ queryKey: ["mercado-phone-sale", saleId] }));
      await qc.invalidateQueries();
      toast.success("Venda registrada.");
      navigate({ to: "/app/vendas/$id", params: { id: saleId as string } });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro ao registrar a venda.");
      setBusy(false);
    }
  }

  if (!perms.registerSales)
    return <p className="text-sm text-muted-foreground">Você não tem permissão para registrar vendas.</p>;

  return (
    <div className="mx-auto max-w-6xl">
      <Link to="/app/vendas" className="mb-4 inline-flex items-center text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="mr-1 h-4 w-4" />Vendas</Link>
      <h1 className="mb-4 text-2xl font-semibold">{reservationId ? "Finalizar venda da reserva" : "Nova venda"}</h1>
      {reservationError && <p role="alert" className="mb-4 text-sm text-destructive">{reservationError instanceof Error ? reservationError.message : "Não foi possível carregar a reserva."}</p>}
      {reservation && reservation.res.status !== "ativa" && <p role="alert" className="mb-4 rounded-lg border p-3 text-sm">Esta reserva não está mais ativa ({reservation.res.status === "convertida" ? "já virou venda" : "cancelada"}).</p>}
      {searchError && <p role="alert" className="mb-4 text-sm text-destructive">Não foi possível carregar os dados da venda. Recarregue a página.</p>}

      <dl className="sticky top-[calc(4rem+env(safe-area-inset-top))] z-20 mb-4 grid grid-cols-3 gap-2 rounded-xl border bg-background/95 p-2 shadow-sm backdrop-blur" aria-label="Totais da venda">
        <Total icon={<ShoppingCart className="h-4 w-4" />} label="Produtos" cents={totals.totalCents} />
        <Total icon={<CreditCard className="h-4 w-4" />} label="Pagamentos" cents={totals.receivedCents + totals.tradeInCents} />
        <Total icon={<Scale className="h-4 w-4" />} label="Saldo" cents={totals.balanceCents} alert={totals.balanceCents < 0} />
      </dl>

      <div className="space-y-4">
        <Section title="Dados da venda">
          <div className="grid gap-4 md:grid-cols-6">
            <Field label="Modelo de venda" id="modelo" className="md:col-span-2">
              <Select value={hasTradeIn ? "upgrade" : "normal"} onValueChange={(v) => setHasTradeIn(v === "upgrade")}>
                <SelectTrigger id="modelo"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="normal">Venda normal</SelectItem><SelectItem value="upgrade">Venda com upgrade</SelectItem></SelectContent>
              </Select>
            </Field>
            <Field label="Cliente" id="cliente" required className="md:col-span-2">
              <div className="flex gap-2">
                <div className="min-w-0 flex-1"><SearchSelect id="cliente" value={client} options={clientOptions} placeholder="Buscar" searchPlaceholder="Nome ou WhatsApp" onChange={(v) => { setClient(v); setEvaluationId(""); }} onCreate={(name) => setClientDialog({ name, whatsapp: "" })} /></div>
                <Button type="button" variant="outline" size="icon" className="shrink-0" aria-label={client === NOVO ? "Editar novo cliente" : "Cadastrar cliente"} onClick={() => setClientDialog(newClient)}>{client === NOVO ? <Pencil className="h-4 w-4" /> : <Plus className="h-4 w-4" />}</Button>
              </div>
            </Field>
            <Field label="Vendedor" id="vendedor" required className="md:col-span-2">
              <SearchSelect id="vendedor" value={sellerId} options={sellerOptions} onChange={setSellerId} />
            </Field>
            <Field label="Tipo de venda" id="tipo-venda" required className="md:col-span-2">
              <SearchSelect id="tipo-venda" value={saleType} options={withValue(data?.saleTypes ?? [], saleType)} onChange={setSaleType} onCreate={setSaleType} searchPlaceholder="Buscar ou digitar um novo" />
            </Field>
            <Field label="Data da venda" id="data-venda" className="md:col-span-2">
              <Input id="data-venda" value={formatDateTime(openedAt)} readOnly disabled title="A venda é registrada com a data e a hora em que for finalizada" />
            </Field>
            <Field label="Tipo de entrega" id="tipo-entrega" className="md:col-span-2">
              <SearchSelect id="tipo-entrega" value={delivery} options={withValue(DELIVERY_OPTIONS, delivery)} onChange={(v) => setDelivery(v === delivery ? "" : v)} onCreate={setDelivery} searchPlaceholder="Buscar ou digitar um novo" />
            </Field>
          </div>
          <Collapsible className="mt-4">
            <CollapsibleTrigger className="group inline-flex items-center gap-1 text-sm font-medium"><ChevronDown className="h-4 w-4 transition-transform group-data-[state=open]:rotate-180" />Mais detalhes</CollapsibleTrigger>
            <CollapsibleContent className="mt-4 grid gap-4 border-t pt-4 md:grid-cols-2">
              <Field label="Canal de venda" id="canal" className="md:col-span-2">
                <SearchSelect id="canal" value={channel} options={withValue(data?.channels ?? [], channel)} onChange={(v) => setChannel(v === channel ? "" : v)} onCreate={setChannel} searchPlaceholder="Buscar ou digitar um novo" />
              </Field>
              <Field label="Observações" id="obs"><Textarea id="obs" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
              <Field label="Observação interna" id="obs-interna"><Textarea id="obs-interna" rows={3} maxLength={1500} placeholder="Só a equipe vê" value={privateNote} onChange={(e) => setPrivateNote(e.target.value)} /></Field>
            </CollapsibleContent>
          </Collapsible>
        </Section>

        <Section title="Itens da venda">
          <div className="grid gap-4 md:grid-cols-6">
            <Field label="Produto" id="produto" required className="md:col-span-4">
              <div className="flex gap-2">
                <div className="min-w-0 flex-1"><SearchSelect id="produto" value={draft.id} options={itemOptions} onChange={pickItem} searchPlaceholder="Nome, modelo, IMEI ou código" empty="Nenhum item com saldo disponível." /></div>
                {draft.id && <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label="Limpar produto" onClick={() => setDraft(EMPTY_ITEM)}><Eraser className="h-4 w-4" /></Button>}
              </div>
            </Field>
            <Field label="Quantidade" id="quantidade" required className="md:col-span-2"><Input id="quantidade" type="number" min="1" step="1" value={draftDevice ? "1" : draft.quantity} disabled={draftDevice} onChange={(e) => setDraft({ ...draft, quantity: e.target.value })} /></Field>
            <Field label="Valor unitário (R$)" id="valor-unitario" required className="md:col-span-3">
              <div className="flex gap-2">
                <Input id="valor-unitario" inputMode="decimal" value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value })} />
                {draft.id.startsWith("p:") && <Button type="button" variant="outline" className="shrink-0" onClick={() => setDraft({ ...draft, price: "0,00", discount: "" })}><Gift className="mr-1 h-4 w-4" />Brinde</Button>}
              </div>
            </Field>
            <Field label={`Desconto (R$)${perms.giveDiscounts ? "" : " — sem permissão"}`} id="desconto-item" className="md:col-span-3">
              <div className="flex gap-2">
                <Input id="desconto-item" inputMode="decimal" value={draft.discount} disabled={!perms.giveDiscounts} onChange={(e) => setDraft({ ...draft, discount: e.target.value })} />
                <Button type="button" variant="outline" size="icon" className="shrink-0" disabled={!perms.giveDiscounts} aria-label="Usar o número digitado como percentual" title="Usar o número digitado como percentual" onClick={draftDiscountPercent}>%</Button>
              </div>
            </Field>
          </div>
          <Button type="button" className="mt-4" onClick={addItem}><Plus className="mr-1 h-4 w-4" />Adicionar produto</Button>

          <div className="relative mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b text-xs text-muted-foreground"><tr><th className="py-2 text-left font-medium">Produto</th><th className="hidden px-2 text-right font-medium sm:table-cell">Quantidade</th><th className="hidden px-2 text-right font-medium sm:table-cell">Valor unitário</th><th className="hidden px-2 text-right font-medium sm:table-cell">Desconto</th><th className="px-2 text-right font-medium">Total</th><th className="w-20"><span className="sr-only">Ações</span></th></tr></thead>
              <tbody>
                {lines.map((l) => {
                  const reserved = l.kind === "device" && l.device.id === reservedDeviceId;
                  return (
                    <tr key={lineId(l)} className="border-b">
                      <td className="py-2"><p className="font-medium">{lineName(l)}{l.priceCents === 0 && <Badge variant="secondary" className="ml-2">Brinde</Badge>}</p>{l.kind === "device" && <p className="text-xs text-muted-foreground">{deviceDetail(l.device)}</p>}<p className="text-xs text-muted-foreground sm:hidden">{l.quantity} × {formatCents(l.priceCents)}{l.discountCents > 0 && ` · desconto ${formatCents(l.discountCents)}`}</p></td>
                      <td className="hidden px-2 text-right tabular-nums sm:table-cell">{l.quantity}</td>
                      <td className="hidden px-2 text-right tabular-nums sm:table-cell">{formatCents(l.priceCents)}</td>
                      <td className="hidden px-2 text-right tabular-nums sm:table-cell">{formatCents(l.discountCents)}</td>
                      <td className="px-2 text-right font-medium tabular-nums">{formatCents(l.priceCents * l.quantity - l.discountCents)}</td>
                      <td className="text-right">{reserved ? <Badge variant="secondary">Reserva</Badge> : <span className="inline-flex">
                        <Button type="button" size="icon" variant="ghost" aria-label={`Editar ${lineName(l)}`} onClick={() => editLine(l)}><Pencil className="h-4 w-4" /></Button>
                        <Button type="button" size="icon" variant="ghost" aria-label={`Remover ${lineName(l)}`} onClick={() => setLines((prev) => prev.filter((x) => lineId(x) !== lineId(l)))}><Trash2 className="h-4 w-4" /></Button>
                      </span>}</td>
                    </tr>
                  );
                })}
                {!lines.length && <tr><td colSpan={6} className="py-4 text-center text-muted-foreground">Nenhum produto adicionado.</td></tr>}
              </tbody>
              {lines.length > 0 && <tfoot><tr className="font-semibold"><td className="py-2">Total</td><td className="hidden px-2 text-right tabular-nums sm:table-cell">{lines.reduce((sum, l) => sum + l.quantity, 0)}</td><td className="hidden sm:table-cell" /><td className="hidden px-2 text-right tabular-nums sm:table-cell">{formatCents(totals.discountCents)}</td><td className="px-2 text-right tabular-nums">{formatCents(totals.totalCents)}</td><td /></tr></tfoot>}
            </table>
          </div>

          <div className="mt-4 flex flex-wrap items-end gap-2">
            <Field label="Desconto total" id="desconto-total" className="w-40"><Input id="desconto-total" inputMode="decimal" value={totalDiscount} disabled={!perms.giveDiscounts || !lines.length} onChange={(e) => setTotalDiscount(e.target.value)} /></Field>
            <Button type="button" variant="outline" disabled={!perms.giveDiscounts || !lines.length} onClick={() => applyTotalDiscount(false)}>Aplicar desconto em R$</Button>
            <Button type="button" variant="outline" disabled={!perms.giveDiscounts || !lines.length} onClick={() => applyTotalDiscount(true)}>Aplicar desconto em %</Button>
            <Button type="button" variant="outline" disabled={!totals.discountCents} onClick={() => setLines((prev) => prev.map((l) => ({ ...l, discountCents: 0 })))}><Eraser className="mr-1 h-4 w-4" />Limpar descontos</Button>
          </div>
        </Section>

        {hasTradeIn && (
          <Section title="Aparelho de entrada" id="aparelho-entrada">
            <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2"><Label>Usar dados de uma avaliação (opcional)</Label>
              <Select value={evaluationId} onValueChange={pickEvaluation}>
                <SelectTrigger><SelectValue placeholder={!clientId ? "Selecione o cliente primeiro" : clientEvaluations.length ? "Escolha a avaliação" : "Nenhuma avaliação para este cliente"} /></SelectTrigger>
                <SelectContent>{clientEvaluations.map((e) => <SelectItem key={e.id} value={e.id}>{e.model} {e.storage} — {formatCents(toCents(e.offered_value))}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5"><Label>Modelo *</Label><Input value={trade.model} onChange={(e) => setTrade({ ...trade, model: e.target.value })} placeholder="iPhone 11" /></div>
            <div className="space-y-1.5"><Label>Armazenamento</Label>
              <Select value={trade.storage} onValueChange={(v) => setTrade({ ...trade, storage: v })}>
                <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
                <SelectContent>{STORAGE_OPTIONS.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5"><Label>Cor</Label><Input value={trade.color} onChange={(e) => setTrade({ ...trade, color: e.target.value })} /></div>
            <div className="space-y-1.5"><Label>Valor acordado (R$) *</Label><Input inputMode="decimal" value={trade.value} onChange={(e)=>setTrade({...trade,value:e.target.value})} aria-label="Valor acordado (R$)" /></div>
            <div className="space-y-1.5"><Label htmlFor="trade-imei1">IMEI 1</Label><Input id="trade-imei1" aria-invalid={!!imeiError} aria-describedby="trade-imei-error" inputMode="numeric" maxLength={15} value={trade.imei1} onChange={(e) => setTrade({ ...trade, imei1: e.target.value })} /></div>
            <div className="space-y-1.5"><Label htmlFor="trade-imei2">IMEI 2</Label><Input id="trade-imei2" aria-invalid={!!imeiError} aria-describedby="trade-imei-error" inputMode="numeric" maxLength={15} value={trade.imei2} onChange={(e) => setTrade({ ...trade, imei2: e.target.value })} /></div>
            {imeiError && <p id="trade-imei-error" role="alert" className="text-sm text-destructive sm:col-span-2">{imeiError}</p>}
            <div className="space-y-1.5"><Label>Número de série</Label><Input value={trade.serial_number} onChange={(e) => setTrade({ ...trade, serial_number: e.target.value })} /></div>
            <div className="space-y-1.5"><Label>Bateria (%)</Label><Input inputMode="numeric" value={trade.battery_health} onChange={(e) => setTrade({ ...trade, battery_health: e.target.value })} /></div>
            <div className="space-y-1.5"><Label>Conservação</Label><Input value={trade.conservation} onChange={(e) => setTrade({ ...trade, conservation: e.target.value })} /></div>
            <div className="space-y-1.5"><Label>Defeitos</Label><Input value={trade.defects} onChange={(e) => setTrade({ ...trade, defects: e.target.value })} /></div>
            <p className="text-xs text-muted-foreground sm:col-span-2">O usado entra no estoque como “Em conferência”, vinculado ao cliente e a esta venda, com o valor acordado como custo de aquisição.</p>
            </div>
          </Section>
        )}

        <Section title="Dados do pagamento">
          {reservation && reservation.payments.length > 0 && (
            <div className="mb-4 rounded-lg border bg-muted/40 p-3 text-sm">
              <p className="font-medium">Já pago na reserva: {formatCents(reservedPaidCents)}</p>
              <ul className="mt-1 text-xs text-muted-foreground">{reservation.payments.map((p) => <li key={p.id}>{p.is_deposit ? "Sinal · " : ""}{PAYMENT_LABEL[p.method]}{p.installments ? ` ${p.installments}x` : ""} · {formatCents(toCents(p.amount))}</li>)}</ul>
              <p className="mt-1 text-xs text-muted-foreground">Esses pagamentos entram na venda sem novo lançamento no financeiro. Informe abaixo só o que falta cobrar.</p>
            </div>
          )}
          <div className="grid gap-4 md:grid-cols-6">
            <Field label="Forma de pagamento" id="forma" className="md:col-span-3">
              <div className="flex gap-2">
                <Select value={payDraft.method} onValueChange={pickMethod}>
                  <SelectTrigger id="forma"><SelectValue placeholder="Selecionar" /></SelectTrigger>
                  <SelectContent>{Object.entries(PAYMENT_LABEL).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}{!hasTradeIn && <SelectItem value={APARELHO}>Aparelho (entrada)</SelectItem>}</SelectContent>
                </Select>
                {payDraft.method && <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label="Limpar pagamento" onClick={() => setPayDraft(EMPTY_PAYMENT)}><Eraser className="h-4 w-4" /></Button>}
              </div>
            </Field>
            <Field label="Valor (R$)" id="valor-pagamento" className="md:col-span-2"><Input id="valor-pagamento" inputMode="decimal" value={payDraft.amount} onChange={(e) => setPayDraft({ ...payDraft, amount: e.target.value })} /></Field>
            <Field label="Parcela" id="parcela">
              <Select value={payDraft.installments} disabled={!hasInstallments(payDraft.method)} onValueChange={(v) => setPayDraft({ ...payDraft, installments: v })}>
                <SelectTrigger id="parcela"><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>{Array.from({ length: 24 }, (_, i) => String(i + 1)).map((n) => <SelectItem key={n} value={n}>{n}x</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field label="Detalhes" id="detalhes" className="md:col-span-6"><Input id="detalhes" maxLength={150} placeholder="Vai para a observação interna da venda" value={payDraft.details} onChange={(e) => setPayDraft({ ...payDraft, details: e.target.value })} /></Field>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button type="button" onClick={addPayment}><Plus className="mr-1 h-4 w-4" />Adicionar pagamento</Button>
            <Button type="button" variant="outline" onClick={() => { setCashGiven(""); setChangeOpen(true); }}><Calculator className="mr-1 h-4 w-4" />Calcular troco</Button>
          </div>

          <div className="relative mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b text-xs text-muted-foreground"><tr><th className="py-2 text-left font-medium">Forma de pagamento</th><th className="px-2 text-right font-medium">Valor</th><th className="px-2 text-right font-medium">Parcela</th><th className="hidden px-2 text-left font-medium sm:table-cell">Detalhes</th><th className="w-10"><span className="sr-only">Ações</span></th></tr></thead>
              <tbody>
                {payments.map((p, idx) => (
                  <tr key={idx} className="border-b">
                    <td className="py-2 font-medium">{PAYMENT_LABEL[p.method]}{p.details && <p className="text-xs font-normal text-muted-foreground sm:hidden">{p.details}</p>}</td><td className="px-2 text-right tabular-nums">{formatCents(p.amountCents)}</td><td className="px-2 text-right">{p.installments ? `${p.installments}x` : "—"}</td><td className="hidden px-2 sm:table-cell">{p.details || "—"}</td>
                    <td className="text-right"><Button type="button" size="icon" variant="ghost" aria-label="Remover pagamento" onClick={() => setPayments((prev) => prev.filter((_, i) => i !== idx))}><Trash2 className="h-4 w-4" /></Button></td>
                  </tr>
                ))}
                {tradeCents > 0 && <tr className="border-b"><td className="py-2 font-medium">Aparelho</td><td className="px-2 text-right tabular-nums">{formatCents(tradeCents)}</td><td className="px-2 text-right">—</td><td className="hidden px-2 sm:table-cell">{trade.model || "Aparelho de entrada"}</td><td /></tr>}
                {!payments.length && tradeCents <= 0 && <tr><td colSpan={5} className="py-4 text-center text-muted-foreground">Nenhum pagamento adicionado.</td></tr>}
              </tbody>
            </table>
          </div>
          {lines.length > 0 && totals.balanceCents > 0 && <p className="mt-3 text-sm text-muted-foreground">Falta receber {formatCents(totals.balanceCents)}. Se finalizar assim, esse valor fica como saldo pendente da venda.</p>}
          {totals.balanceCents < 0 && <p role="alert" className="mt-3 text-sm text-destructive">Os pagamentos passam do total em {formatCents(-totals.balanceCents)}.</p>}
          {mpWarning && mpPending && (
            <div role="alert" className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300">
              <p className="font-medium">Conferência com o Mercado Phone</p>
              <ul className="mt-1 list-disc pl-4">{mpWarning.lines.map((l) => <li key={l}>{l}</li>)}</ul>
              <p className="mt-1 text-xs">A venda pode ser finalizada no Gestão MLI, mas não será sincronizada até o problema ser resolvido. Clique em “Confirmar mesmo assim” para seguir.</p>
            </div>
          )}
          <div className="sticky bottom-16 mt-6 border-t bg-card pt-4 lg:static">
            <Button size="lg" className="w-full bg-success text-success-foreground hover:bg-success/90 sm:w-auto" onClick={submit} disabled={busy || !data || !lines.length}>
              {busy ? <><Loader2 className="mr-1 h-4 w-4 animate-spin" />Registrando…</> : <><Check className="mr-1 h-4 w-4" />{mpPending ? "Confirmar mesmo assim" : "Finalizar venda"}</>}
            </Button>
          </div>
        </Section>
      </div>

      <Dialog open={!!clientDialog} onOpenChange={(o) => !o && setClientDialog(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Novo cliente</DialogTitle></DialogHeader>
          <form id="novo-cliente" className="space-y-4" onSubmit={(e) => { e.preventDefault(); const name = clientDialog?.name.trim(); if (!name) { toast.error("Informe o nome do cliente."); return; } setNewClient({ name, whatsapp: clientDialog!.whatsapp.trim() }); setClient(NOVO); setEvaluationId(""); setClientDialog(null); }}>
            <Field label="Nome" id="novo-nome" required><Input id="novo-nome" autoFocus value={clientDialog?.name ?? ""} onChange={(e) => setClientDialog((c) => c && { ...c, name: e.target.value })} /></Field>
            <Field label="WhatsApp" id="novo-whatsapp"><Input id="novo-whatsapp" inputMode="tel" value={clientDialog?.whatsapp ?? ""} onChange={(e) => setClientDialog((c) => c && { ...c, whatsapp: e.target.value })} /></Field>
            <p className="text-xs text-muted-foreground">O cadastro é criado quando a venda for finalizada.</p>
          </form>
          <DialogFooter><Button type="submit" form="novo-cliente">Usar este cliente</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={changeOpen} onOpenChange={setChangeOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Calcular troco</DialogTitle></DialogHeader>
          <p className="text-sm">Falta receber: <strong>{formatCents(Math.max(0, totals.balanceCents))}</strong></p>
          <Field label="Valor entregue pelo cliente (R$)" id="valor-entregue"><Input id="valor-entregue" autoFocus inputMode="decimal" value={cashGiven} onChange={(e) => setCashGiven(e.target.value)} /></Field>
          <p className="text-lg font-semibold">Troco: {formatCents(Math.max(0, (parseBRLToCents(cashGiven) ?? 0) - Math.max(0, totals.balanceCents)))}</p>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const hasInstallments = (method: string) => method === "cartao_credito" || method === "crediario";

function Section({ title, id, children }: { title: string; id?: string; children: ReactNode }) {
  return <section {...(id ? { id } : {})} className="rounded-xl border bg-card"><h2 className="border-b px-5 py-3 font-semibold">{title}</h2><div className="p-5">{children}</div></section>;
}

function Field({ label, id, required, className, children }: { label: string; id: string; required?: boolean; className?: string; children: ReactNode }) {
  return <div className={cn("min-w-0 space-y-1.5", className)}><Label htmlFor={id}>{required && <span className="mr-0.5 text-destructive" aria-hidden>*</span>}{label}</Label>{children}</div>;
}

function Total({ icon, label, cents, alert }: { icon: ReactNode; label: string; cents: number; alert?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg border bg-card p-2 sm:p-3">
      <span className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-md bg-success/15 text-success sm:flex">{icon}</span>
      <div className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className={cn("truncate text-sm font-semibold tabular-nums sm:text-lg", alert && "text-destructive")}>{formatCents(cents)}</dd></div>
    </div>
  );
}
