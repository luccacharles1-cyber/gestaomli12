import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, Calculator, Check, ChevronDown, CreditCard, Eraser, Gift, History, Loader2, Pencil, Plus, Scale, ShoppingCart, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { useStore } from "@/lib/store-context";
import { centsToDecimal, centsToInput, formatCents, parseBRLToCents, toCents } from "@/lib/money";
import { PAYMENT_LABEL, type PaymentMethod } from "@/lib/sales";
import { DELIVERY_OPTIONS, DEVICE_METHOD, TEXT_METHODS, distributeDiscount, internalNote, parsePayments, paymentsText, percentOf } from "@/lib/sale-form";
import type { SavedItem } from "@/lib/sale-actions";
import { birthDateError } from "@/lib/birthdays";
import { formatDateTime, todayISO } from "@/lib/format";
import { Field, Section, Total, hasInstallments } from "@/components/app/SaleFormParts";
import { SearchSelect } from "@/components/app/SearchSelect";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type LoadedSale = {
  version: string | null; code: string; date: string; clientId: string; clientName: string; seller: string; saleType: string; channel: string; delivery: string; note: string; publicNote: string; paymentText: string;
  discountCents: number; tradeInCents: number; netReceivedCents: number; items: SavedItem[]; payments: Array<{ id: string; method: PaymentMethod; amountCents: number; installments: number | null }>; cancelled: boolean;
};
type Client = { id: string; name: string; whatsapp: string | null; document: string | null; email: string | null; address: string | null; birth_date: string | null };
export type SaleEditOptions = {
  clients: Client[];
  devices: Array<{ id: string; model: string; storage: string | null; color: string | null; imei1: string | null; imei2: string | null; serial_number: string | null; sale_price: number | null }>;
  products: Array<{ id: string; name: string; quantity: number; sale_price: number | null; category: string | null }>;
  members: Array<{ user_id: string | null; email: string | null; mp_seller_name: string | null }>;
  types: string[]; channels: string[]; sellers: string[];
};
export type SaleEditProps = { id: string; gestao: boolean; loaded: LoadedSale; options: SaleEditOptions };

/** `key`: "s:<id>" item já gravado, "d:<id>" aparelho e "p:<id>" produto vindos do estoque. */
type Line = { key: string; name: string; detail: string; isDevice: boolean; quantity: number; priceCents: number; discountCents: number; stock: number | null };
/** `id` só nos pagamentos já gravados de venda do Gestão. `amountCents` null = o Mercado Phone não informou o valor. */
type Pay = { key: string; id?: string; method: string; amountCents: number | null; installments: string; details: string };
const SEM = "sem";
const EMPTY_ITEM = { key: "", quantity: "1", price: "", discount: "" };
const EMPTY_PAYMENT = { method: "", amount: "", installments: "", details: "" };
const TEXT_LABEL: Record<string, string> = { PIX: "Pix", DINHEIRO: "Dinheiro", "CARTAO DE CREDITO": "Cartão de crédito", "CARTAO DE DEBITO": "Cartão de débito", CREDIARIO: "Crediário próprio", APARELHO: "Aparelho", OUTRO: "Outro" };
const withValue = (list: string[], v: string) => (v && !list.includes(v) ? [v, ...list] : list).map((x) => ({ value: x, label: x }));

/** Editar venda: o mesmo formulário da Nova venda, já preenchido. Grava só por sale_edit / historical_sale_edit. */
export function SaleEditForm({ id, gestao, loaded, options }: SaleEditProps) {
  const { store, perms } = useStore();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [d, setD] = useState({ client: loaded.clientId || SEM, seller: loaded.seller, saleType: loaded.saleType, channel: loaded.channel, delivery: loaded.delivery, note: loaded.note, publicNote: loaded.publicNote, date: loaded.date });
  const set = (p: Partial<typeof d>) => setD((x) => ({ ...x, ...p }));
  const [clientDialog, setClientDialog] = useState<Partial<Client> | null>(null);
  const [logs, setLogs] = useState(false);

  const [initialLines] = useState<Line[]>(() => {
    const parts = distributeDiscount(loaded.items.map((i) => i.priceCents * i.quantity), loaded.discountCents);
    return loaded.items.map((i, n) => ({ key: `s:${i.id}`, name: i.name, detail: i.detail, isDevice: i.isDevice, quantity: i.quantity, priceCents: i.priceCents, discountCents: parts[n] ?? 0, stock: null }));
  });
  const [lines, setLines] = useState(initialLines);
  const [draft, setDraft] = useState(EMPTY_ITEM);
  const [editing, setEditing] = useState<Line | null>(null);
  const [totalDiscount, setTotalDiscount] = useState("");

  const [initialPays] = useState<Pay[]>(() => {
    if (gestao) return loaded.payments.map((p) => ({ key: p.id, id: p.id, method: p.method, amountCents: p.amountCents, installments: p.installments ? String(p.installments) : "", details: "" }));
    return parsePayments(loaded.paymentText).map((p, n) => ({ ...p, key: `t${n}` }));
  });
  const [pays, setPays] = useState(initialPays);
  const [payDraft, setPayDraft] = useState(EMPTY_PAYMENT);
  const [changeOpen, setChangeOpen] = useState(false);
  const [cashGiven, setCashGiven] = useState("");

  const canValues = gestao ? perms.cancelSales : true;
  const canDiscount = canValues && (!gestao || perms.giveDiscounts);
  const methods: Array<[string, string]> = gestao ? Object.entries(PAYMENT_LABEL) : TEXT_METHODS.map((m) => [m, TEXT_LABEL[m]!]);
  const methodLabel = (m: string) => (gestao ? PAYMENT_LABEL[m as PaymentMethod] : TEXT_LABEL[m]) ?? m;
  const installmentsOf = (m: string) => hasInstallments(m) || m === "CARTAO DE CREDITO" || m === "CREDIARIO";

  const gross = lines.map((l) => l.priceCents * l.quantity);
  const discountCents = lines.reduce((a, l) => a + l.discountCents, 0);
  const total = gross.reduce((a, b) => a + b, 0) - discountCents;
  // Recebimentos registrados depois da venda (fora da lista de pagamentos) continuam valendo.
  const laterCents = gestao ? loaded.netReceivedCents - loaded.payments.reduce((a, p) => a + p.amountCents, 0) : 0;
  const unknownPay = !gestao && (!pays.length || pays.some((p) => p.amountCents == null));
  const paid = pays.reduce((a, p) => a + (p.amountCents ?? 0), 0) + laterCents + loaded.tradeInCents;
  const balance = total - paid;
  const upgrade = gestao ? loaded.tradeInCents > 0 : pays.some((p) => p.method === DEVICE_METHOD);

  const chosen = new Set(lines.map((l) => l.key));
  const draftDevice = editing ? editing.isDevice : draft.key.startsWith("d:");
  const itemOptions = [
    ...(editing ? [{ value: editing.key, label: editing.name, hint: editing.detail || "Item desta venda" }] : []),
    ...options.devices.map((x) => ({ value: `d:${x.id}`, label: [x.model, x.storage].filter(Boolean).join(" "), hint: [x.color, x.imei1 && `IMEI ${x.imei1}`, x.sale_price != null ? formatCents(toCents(x.sale_price)) : "Preço pendente"].filter(Boolean).join(" · "), search: [x.imei1, x.imei2, x.serial_number].filter(Boolean).join(" ") })),
    ...options.products.map((x) => ({ value: `p:${x.id}`, label: x.name, hint: `Saldo ${x.quantity} · ${x.sale_price != null ? formatCents(toCents(x.sale_price)) : "Preço pendente"}`, search: x.category ?? "" })),
  ].filter((o, n, all) => !chosen.has(o.value) && all.findIndex((x) => x.value === o.value) === n);

  function pickItem(key: string) {
    if (editing) {
      if (key === editing.key) return;
      toast.error("Você está editando um item. Conclua ou limpe antes de escolher outro.");
      return;
    }
    const price = key.startsWith("d:") ? options.devices.find((x) => `d:${x.id}` === key)?.sale_price : options.products.find((x) => `p:${x.id}` === key)?.sale_price;
    setDraft({ ...EMPTY_ITEM, key, price: price != null ? centsToInput(toCents(price)) : "" });
  }
  /** Limpar durante a edição devolve o item como estava. */
  function clearDraft() {
    if (editing) setLines((l) => [...l, editing]);
    setEditing(null); setDraft(EMPTY_ITEM);
  }
  function addItem() {
    const option = itemOptions.find((o) => o.value === draft.key);
    if (!option) { toast.error("Selecione o produto."); return; }
    const quantity = draftDevice ? 1 : Number(draft.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999) { toast.error("Quantidade deve ser inteira e maior que zero."); return; }
    const stock = editing ? editing.stock : draftDevice ? 1 : (options.products.find((x) => `p:${x.id}` === draft.key)?.quantity ?? 0);
    if (stock != null && quantity > stock) { toast.error("Quantidade acima do saldo disponível."); return; }
    const priceCents = parseBRLToCents(draft.price);
    if (priceCents == null || (gestao && draftDevice && priceCents <= 0)) { toast.error(draftDevice ? "Informe o valor unitário." : "Informe o valor unitário (0,00 para brinde)."); return; }
    const lineDiscount = draft.discount.trim() ? parseBRLToCents(draft.discount) : 0;
    if (lineDiscount == null) { toast.error("Desconto inválido."); return; }
    if (lineDiscount > priceCents * quantity) { toast.error("O desconto não pode ser maior que o valor do item."); return; }
    setLines((l) => [...l, { key: draft.key, name: option.label, detail: editing ? editing.detail : option.hint, isDevice: draftDevice, quantity, priceCents, discountCents: lineDiscount, stock }]);
    setEditing(null); setDraft(EMPTY_ITEM);
  }
  function editLine(l: Line) {
    if (draft.key) { toast.error("Adicione ou limpe o produto que está no formulário antes de editar outro."); return; }
    setLines((prev) => prev.filter((x) => x.key !== l.key));
    setEditing(l);
    setDraft({ key: l.key, quantity: String(l.quantity), price: centsToInput(l.priceCents) || "0,00", discount: l.discountCents ? centsToInput(l.discountCents) : "" });
    document.getElementById("produto")?.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  function draftDiscountPercent() {
    const base = (parseBRLToCents(draft.price) ?? 0) * (draftDevice ? 1 : Number(draft.quantity) || 0);
    const cents = percentOf(draft.discount, base);
    if (cents == null || base <= 0) { toast.error("Informe o valor do item e um percentual de 0 a 100."); return; }
    setDraft({ ...draft, discount: centsToInput(cents) });
  }
  function applyTotalDiscount(percent: boolean) {
    const sum = gross.reduce((a, b) => a + b, 0);
    const cents = percent ? percentOf(totalDiscount, sum) : parseBRLToCents(totalDiscount);
    if (cents == null) { toast.error(percent ? "Informe um percentual de 0 a 100." : "Informe o desconto em reais."); return; }
    if (cents > sum) { toast.error("O desconto não pode ser maior que o total."); return; }
    const parts = distributeDiscount(gross, cents);
    setLines((prev) => prev.map((l, i) => ({ ...l, discountCents: parts[i] ?? 0 })));
    setTotalDiscount("");
  }
  function pickMethod(method: string) {
    setPayDraft((p) => ({ ...p, method, amount: p.amount.trim() || balance <= 0 || unknownPay ? p.amount : centsToInput(balance), installments: installmentsOf(method) ? p.installments || "1" : "" }));
  }
  function addPayment() {
    if (!payDraft.method) { toast.error("Selecione a forma de pagamento."); return; }
    const amountCents = parseBRLToCents(payDraft.amount) ?? 0;
    if (amountCents <= 0) { toast.error("Informe o valor do pagamento."); return; }
    setPays((l) => [...l, { ...payDraft, key: crypto.randomUUID(), amountCents }]);
    setPayDraft(EMPTY_PAYMENT);
  }
  function editPayment(p: Pay) {
    if (payDraft.method) { toast.error("Adicione ou limpe o pagamento que está no formulário antes de editar outro."); return; }
    setPays((l) => l.filter((x) => x.key !== p.key));
    setPayDraft({ method: p.method, amount: p.amountCents == null ? "" : centsToInput(p.amountCents), installments: p.installments || (installmentsOf(p.method) ? "1" : ""), details: p.details });
  }

  async function save() {
    if (busy) return;
    const fail = (m: string) => { toast.error(m); };
    if (draft.key) return fail("Clique em “Adicionar produto” para incluir o item que está no formulário, ou limpe o campo.");
    if (payDraft.method) return fail("Clique em “Adicionar pagamento” para incluir o pagamento, ou limpe o campo.");
    if (!lines.length) return fail("A venda precisa de ao menos um item. Para desfazer a venda inteira, use Cancelar a venda.");
    if (gestao && balance < 0) return fail("Os pagamentos passam do total. Ajuste os pagamentos ou use Devolução/Troca.");
    if (!gestao && !d.date) return fail("Informe a data da venda.");
    const same = (a: Line, b: Line | undefined) => !!b && a.quantity === b.quantity && a.priceCents === b.priceCents;
    const itemsChanged = lines.length !== initialLines.length || lines.some((l) => !same(l, initialLines.find((x) => x.key === l.key)));
    const paysChanged = pays.length !== initialPays.length || pays.some((p) => !initialPays.some((x) => x.key === p.key));
    const data: Record<string, unknown> = { version: loaded.version, client_id: d.client === SEM ? "" : d.client, channel: d.channel };
    if (itemsChanged) data["items"] = lines.map((l) => ({ [l.key.startsWith("s:") ? "id" : l.isDevice ? "device_id" : "accessory_id"]: l.key.slice(2), quantity: l.quantity, price: centsToDecimal(l.priceCents) }));
    if (discountCents !== loaded.discountCents) data["discount"] = centsToDecimal(discountCents);
    if (gestao) {
      const added = pays.filter((p) => !p.id);
      Object.assign(data, { seller_id: d.seller, sale_type: d.saleType, delivery_type: d.delivery, notes: d.publicNote, internal_note: internalNote(d.note, added.map((p) => ({ label: methodLabel(p.method), details: p.details }))) });
      if (paysChanged) data["payments"] = pays.map((p) => (p.id ? { id: p.id } : { method: p.method, amount: centsToDecimal(p.amountCents!), installments: p.installments || null }));
    } else {
      Object.assign(data, { seller_name: d.seller, lead_source: d.saleType, sold_on: d.date });
      if (paysChanged) {
        const text = paymentsText(pays);
        if (text.length > 200) return fail("Os detalhes dos pagamentos estão longos demais. Resuma os textos.");
        data["payment_method"] = text;
      }
    }
    setBusy(true);
    const res = gestao ? await supabase.rpc("sale_edit", { _sale_id: id, _data: data as Json, _mode: "edicao" }) : await supabase.rpc("historical_sale_edit", { _id: id, _data: data as Json, _mode: "edicao" });
    setBusy(false);
    if (res.error) return fail(res.error.message);
    toast.success("Venda atualizada.");
    for (const w of (res.data as { warnings?: string[] } | null)?.warnings ?? []) toast.warning(w, { duration: 12_000 });
    void qc.invalidateQueries();
    void (gestao ? navigate({ to: "/app/vendas/$id", params: { id } }) : navigate({ to: "/app/vendas/historico/$id", params: { id } }));
  }

  const noValues = "Alterar itens e valores exige a permissão de cancelar vendas.";
  return (
    <div className="mx-auto max-w-6xl">
      <Link to="/app/vendas" className="mb-4 inline-flex items-center text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="mr-1 h-4 w-4" />Vendas</Link>
      <h1 className="mb-4 text-2xl font-semibold">Editar venda · {loaded.code}</h1>

      <dl className="sticky top-[calc(4rem+env(safe-area-inset-top))] z-20 mb-4 grid grid-cols-3 gap-2 rounded-xl border bg-background/95 p-2 shadow-sm backdrop-blur" aria-label="Totais da venda">
        <Total icon={<ShoppingCart className="h-4 w-4" />} label="Produtos" cents={total} />
        <Total icon={<CreditCard className="h-4 w-4" />} label="Pagamentos" cents={unknownPay ? null : paid} />
        <Total icon={<Scale className="h-4 w-4" />} label="Saldo" cents={unknownPay ? null : balance} alert={!unknownPay && balance < 0} />
      </dl>
      {!gestao && <p className="mb-4 rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">Esta venda veio do Mercado Phone. O que você mudar aqui vale só no Gestão MLI: <strong>lá continua como está</strong>.</p>}

      <div className="space-y-4">
        <Section title="Dados da venda" action={<Button type="button" variant="outline" size="sm" onClick={() => setLogs(true)}><History className="mr-1 h-4 w-4" />Ver logs</Button>}>
          <div className="grid gap-4 md:grid-cols-6">
            <Field label="Modelo de venda" id="modelo" className="md:col-span-2"><Input id="modelo" disabled value={upgrade ? "Venda com upgrade" : "Venda normal"} title={gestao ? "O aparelho de entrada não muda na edição" : "Acompanha a forma de pagamento Aparelho"} /></Field>
            <Field label="Cliente" id="cliente" required className="md:col-span-2">
              <div className="flex gap-2">
                <div className="min-w-0 flex-1"><SearchSelect id="cliente" value={d.client} placeholder="Buscar" searchPlaceholder="Nome ou WhatsApp" onChange={(client) => set({ client })} onCreate={(name) => setClientDialog({ name })} options={[{ value: SEM, label: loaded.clientName && !loaded.clientId ? `${loaded.clientName} (sem cadastro)` : "Sem cliente / avulso" }, ...options.clients.map((c) => ({ value: c.id, label: c.name, ...(c.whatsapp ? { hint: c.whatsapp, search: c.whatsapp.replace(/\D/g, "") } : {}) }))]} /></div>
                <Button type="button" variant="outline" size="icon" className="shrink-0" aria-label="Editar dados do cliente" disabled={d.client === SEM} onClick={() => setClientDialog(options.clients.find((c) => c.id === d.client) ?? null)}><Pencil className="h-4 w-4" /></Button>
                <Button type="button" variant="outline" size="icon" className="shrink-0" aria-label="Cadastrar cliente" onClick={() => setClientDialog({ name: d.client === SEM ? loaded.clientName : "" })}><Plus className="h-4 w-4" /></Button>
              </div>
            </Field>
            <Field label="Vendedor" id="vendedor" required className="md:col-span-2">{gestao
              ? <SearchSelect id="vendedor" value={d.seller} onChange={(seller) => set({ seller })} options={options.members.filter((m) => m.user_id).map((m) => ({ value: m.user_id!, label: m.mp_seller_name || m.email || "Sem nome" }))} />
              : <SearchSelect id="vendedor" value={d.seller} onChange={(seller) => set({ seller })} onCreate={(seller) => set({ seller })} options={withValue(options.sellers, d.seller)} />}</Field>
            <Field label="Tipo de venda" id="tipo-venda" required className="md:col-span-2"><SearchSelect id="tipo-venda" value={d.saleType} options={withValue(options.types, d.saleType)} onChange={(saleType) => set({ saleType })} onCreate={(saleType) => set({ saleType })} searchPlaceholder="Buscar ou digitar um novo" /></Field>
            <Field label="Data da venda" id="data-venda" className="md:col-span-2">{gestao ? <Input id="data-venda" value={loaded.date} disabled title="A data acompanha o caixa e não muda" /> : <Input id="data-venda" type="date" max={todayISO()} value={d.date} onChange={(e) => set({ date: e.target.value })} />}</Field>
            {gestao ? <Field label="Tipo de entrega" id="tipo-entrega" className="md:col-span-2"><SearchSelect id="tipo-entrega" value={d.delivery} options={withValue(DELIVERY_OPTIONS, d.delivery)} onChange={(v) => set({ delivery: v === d.delivery ? "" : v })} onCreate={(delivery) => set({ delivery })} searchPlaceholder="Buscar ou digitar um novo" /></Field>
              : <Field label="Canal de venda" id="canal" className="md:col-span-2"><SearchSelect id="canal" value={d.channel} options={withValue(options.channels, d.channel)} onChange={(v) => set({ channel: v === d.channel ? "" : v })} onCreate={(channel) => set({ channel })} searchPlaceholder="Buscar ou digitar um novo" /></Field>}
          </div>
          {gestao && <Collapsible className="mt-4">
            <CollapsibleTrigger className="group inline-flex items-center gap-1 text-sm font-medium"><ChevronDown className="h-4 w-4 transition-transform group-data-[state=open]:rotate-180" />Mais detalhes</CollapsibleTrigger>
            <CollapsibleContent className="mt-4 grid gap-4 border-t pt-4 md:grid-cols-2">
              <Field label="Canal de venda" id="canal" className="md:col-span-2"><SearchSelect id="canal" value={d.channel} options={withValue(options.channels, d.channel)} onChange={(v) => set({ channel: v === d.channel ? "" : v })} onCreate={(channel) => set({ channel })} searchPlaceholder="Buscar ou digitar um novo" /></Field>
              <Field label="Observações" id="obs"><Textarea id="obs" rows={3} maxLength={2000} value={d.publicNote} onChange={(e) => set({ publicNote: e.target.value })} /></Field>
              <Field label="Observação interna" id="obs-interna"><Textarea id="obs-interna" rows={3} maxLength={1500} placeholder="Só a equipe vê" value={d.note} onChange={(e) => set({ note: e.target.value })} /></Field>
            </CollapsibleContent>
          </Collapsible>}
        </Section>

        <Section title="Itens da venda">
          {!canValues && <p className="mb-4 text-sm text-muted-foreground">{noValues}</p>}
          <fieldset disabled={!canValues} className="min-w-0">
            <div className="grid gap-4 md:grid-cols-6">
              <Field label="Produto" id="produto" required className="md:col-span-4">
                <div className="flex gap-2">
                  <div className="min-w-0 flex-1"><SearchSelect id="produto" value={draft.key} options={itemOptions} disabled={!canValues} onChange={pickItem} searchPlaceholder="Nome, modelo ou IMEI" empty="Nenhum item com saldo disponível." /></div>
                  {draft.key && <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label={editing ? "Desistir de editar o item" : "Limpar produto"} onClick={clearDraft}><Eraser className="h-4 w-4" /></Button>}
                </div>
              </Field>
              <Field label="Quantidade" id="quantidade" required className="md:col-span-2"><Input id="quantidade" type="number" min="1" step="1" value={draftDevice ? "1" : draft.quantity} disabled={draftDevice} onChange={(e) => setDraft({ ...draft, quantity: e.target.value })} /></Field>
              <Field label="Valor unitário (R$)" id="valor-unitario" required className="md:col-span-3">
                <div className="flex gap-2">
                  <Input id="valor-unitario" inputMode="decimal" value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value })} />
                  {draft.key && !draftDevice && <Button type="button" variant="outline" className="shrink-0" onClick={() => setDraft({ ...draft, price: "0,00", discount: "" })}><Gift className="mr-1 h-4 w-4" />Brinde</Button>}
                </div>
              </Field>
              <Field label="Desconto (R$)" id="desconto-item" className="md:col-span-3">
                <div className="flex gap-2">
                  <Input id="desconto-item" inputMode="decimal" value={draft.discount} disabled={!canDiscount} onChange={(e) => setDraft({ ...draft, discount: e.target.value })} />
                  <Button type="button" variant="outline" size="icon" className="shrink-0" disabled={!canDiscount} aria-label="Usar o número digitado como percentual" title="Usar o número digitado como percentual" onClick={draftDiscountPercent}>%</Button>
                </div>
              </Field>
            </div>
            <Button type="button" className="mt-4" onClick={addItem}>{editing ? <Check className="mr-1 h-4 w-4" /> : <Plus className="mr-1 h-4 w-4" />}{editing ? "Atualizar produto" : "Adicionar produto"}</Button>

            <div className="relative mt-4 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b text-xs text-muted-foreground"><tr><th className="w-20"><span className="sr-only">Ações</span></th><th className="py-2 text-left font-medium">Produto</th><th className="hidden px-2 text-right font-medium sm:table-cell">Quantidade</th><th className="hidden px-2 text-right font-medium sm:table-cell">Valor unitário</th><th className="hidden px-2 text-right font-medium sm:table-cell">Desconto</th><th className="px-2 text-right font-medium">Total</th></tr></thead>
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.key} className="border-b">
                      <td><span className="inline-flex">
                        <Button type="button" size="icon" variant="ghost" aria-label={`Editar ${l.name}`} onClick={() => editLine(l)}><Pencil className="h-4 w-4 text-primary" /></Button>
                        <Button type="button" size="icon" variant="ghost" aria-label={`Remover ${l.name}`} onClick={() => setLines((prev) => prev.filter((x) => x.key !== l.key))}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                      </span></td>
                      <td className="py-2"><p className="break-words font-medium">{l.name}{l.priceCents === 0 && <Badge variant="secondary" className="ml-2">Brinde</Badge>}{!l.key.startsWith("s:") && <Badge variant="outline" className="ml-2">Novo</Badge>}</p>{l.detail && <p className="text-xs text-muted-foreground">{l.detail}</p>}<p className="text-xs text-muted-foreground sm:hidden">{l.quantity} × {formatCents(l.priceCents)}{l.discountCents > 0 && ` · desconto ${formatCents(l.discountCents)}`}</p></td>
                      <td className="hidden px-2 text-right tabular-nums sm:table-cell">{l.quantity}</td>
                      <td className="hidden px-2 text-right tabular-nums sm:table-cell">{formatCents(l.priceCents)}</td>
                      <td className="hidden px-2 text-right tabular-nums sm:table-cell">{formatCents(l.discountCents)}</td>
                      <td className="px-2 text-right font-medium tabular-nums">{formatCents(l.priceCents * l.quantity - l.discountCents)}</td>
                    </tr>
                  ))}
                  {!lines.length && <tr><td colSpan={6} className="py-4 text-center text-muted-foreground">Nenhum produto na venda.</td></tr>}
                </tbody>
                {lines.length > 0 && <tfoot><tr className="font-semibold"><td /><td className="py-2">Total</td><td className="hidden px-2 text-right tabular-nums sm:table-cell">{lines.reduce((a, l) => a + l.quantity, 0)}</td><td className="hidden sm:table-cell" /><td className="hidden px-2 text-right tabular-nums sm:table-cell">{formatCents(discountCents)}</td><td className="px-2 text-right tabular-nums">{formatCents(total)}</td></tr></tfoot>}
              </table>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">Item retirado volta ao estoque ao salvar. Item novo dá baixa.</p>

            <div className="mt-4 flex flex-wrap items-end gap-2">
              <Field label="Desconto total" id="desconto-total" className="w-40"><Input id="desconto-total" inputMode="decimal" value={totalDiscount} disabled={!canDiscount || !lines.length} onChange={(e) => setTotalDiscount(e.target.value)} /></Field>
              <Button type="button" variant="outline" disabled={!canDiscount || !lines.length} onClick={() => applyTotalDiscount(false)}>Aplicar desconto em R$</Button>
              <Button type="button" variant="outline" disabled={!canDiscount || !lines.length} onClick={() => applyTotalDiscount(true)}>Aplicar desconto em %</Button>
              <Button type="button" variant="outline" disabled={!discountCents} onClick={() => setLines((prev) => prev.map((l) => ({ ...l, discountCents: 0 })))}><Eraser className="mr-1 h-4 w-4" />Limpar descontos</Button>
            </div>
          </fieldset>
        </Section>

        <Section title="Dados do pagamento">
          {!canValues && <p className="mb-4 text-sm text-muted-foreground">{noValues}</p>}
          <fieldset disabled={!canValues} className="min-w-0">
            <div className="grid gap-4 md:grid-cols-6">
              <Field label="Forma de pagamento" id="forma" className="md:col-span-3">
                <div className="flex gap-2">
                  <Select value={payDraft.method} onValueChange={pickMethod} disabled={!canValues}><SelectTrigger id="forma"><SelectValue placeholder="Selecionar" /></SelectTrigger><SelectContent>{methods.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}{payDraft.method && !methods.some(([v]) => v === payDraft.method) && <SelectItem value={payDraft.method}>{payDraft.method}</SelectItem>}</SelectContent></Select>
                  {payDraft.method && <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label="Limpar pagamento" onClick={() => setPayDraft(EMPTY_PAYMENT)}><Eraser className="h-4 w-4" /></Button>}
                </div>
              </Field>
              <Field label="Valor (R$)" id="valor-pagamento" className="md:col-span-2"><Input id="valor-pagamento" inputMode="decimal" value={payDraft.amount} onChange={(e) => setPayDraft({ ...payDraft, amount: e.target.value })} /></Field>
              <Field label="Parcela" id="parcela"><Select value={payDraft.installments} disabled={!canValues || !installmentsOf(payDraft.method)} onValueChange={(v) => setPayDraft({ ...payDraft, installments: v })}><SelectTrigger id="parcela"><SelectValue placeholder="—" /></SelectTrigger><SelectContent>{Array.from({ length: 24 }, (_, i) => String(i + 1)).map((n) => <SelectItem key={n} value={n}>{n}x</SelectItem>)}</SelectContent></Select></Field>
              <Field label="Detalhes" id="detalhes" className="md:col-span-6"><Input id="detalhes" maxLength={gestao ? 150 : 60} placeholder={gestao ? "Vai para a observação interna da venda" : ""} value={payDraft.details} onChange={(e) => setPayDraft({ ...payDraft, details: e.target.value })} /></Field>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button type="button" onClick={addPayment}><Plus className="mr-1 h-4 w-4" />Adicionar pagamento</Button>
              <Button type="button" variant="outline" onClick={() => { setCashGiven(""); setChangeOpen(true); }}><Calculator className="mr-1 h-4 w-4" />Calcular troco</Button>
            </div>
            <div className="relative mt-4 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b text-xs text-muted-foreground"><tr><th className="w-20"><span className="sr-only">Ações</span></th><th className="py-2 text-left font-medium">Forma de pagamento</th><th className="px-2 text-right font-medium">Valor</th><th className="px-2 text-right font-medium">Parcela</th><th className="hidden px-2 text-left font-medium sm:table-cell">Detalhes</th></tr></thead>
                <tbody>
                  {pays.map((p) => (
                    <tr key={p.key} className="border-b">
                      <td><span className="inline-flex">
                        <Button type="button" size="icon" variant="ghost" aria-label={`Editar pagamento ${methodLabel(p.method)}`} onClick={() => editPayment(p)}><Pencil className="h-4 w-4 text-primary" /></Button>
                        <Button type="button" size="icon" variant="ghost" aria-label={`Remover pagamento ${methodLabel(p.method)}`} onClick={() => setPays((l) => l.filter((x) => x.key !== p.key))}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                      </span></td>
                      <td className="py-2 font-medium">{methodLabel(p.method)}{p.details && <p className="text-xs font-normal text-muted-foreground sm:hidden">{p.details}</p>}</td><td className="px-2 text-right tabular-nums">{p.amountCents == null ? <span className="text-muted-foreground">Não informado</span> : formatCents(p.amountCents)}</td><td className="px-2 text-right">{p.installments ? `${p.installments}x` : "—"}</td><td className="hidden px-2 sm:table-cell">{p.details || "—"}</td>
                    </tr>
                  ))}
                  {loaded.tradeInCents > 0 && <tr className="border-b"><td /><td className="py-2 font-medium">Aparelho</td><td className="px-2 text-right tabular-nums">{formatCents(loaded.tradeInCents)}</td><td className="px-2 text-right">—</td><td className="hidden px-2 sm:table-cell">Aparelho de entrada</td></tr>}
                  {laterCents !== 0 && <tr className="border-b"><td /><td className="py-2 font-medium">Recebido depois da venda</td><td className="px-2 text-right tabular-nums">{formatCents(laterCents)}</td><td className="px-2 text-right">—</td><td className="hidden px-2 sm:table-cell">Pelo Financeiro</td></tr>}
                  {!pays.length && !loaded.tradeInCents && !laterCents && <tr><td colSpan={5} className="py-4 text-center text-muted-foreground">Nenhum pagamento informado.</td></tr>}
                </tbody>
              </table>
            </div>
            {unknownPay && pays.length > 0 && <p className="mt-3 text-sm text-muted-foreground">O Mercado Phone não enviou o valor de cada pagamento. Se quiser, clique no lápis e preencha.</p>}
            {gestao && pays.some((p) => !p.id) && <p className="mt-3 text-sm text-muted-foreground">Ao salvar, o pagamento retirado é estornado no Financeiro e o novo é lançado.</p>}
            {!unknownPay && balance > 0 && <p className="mt-3 text-sm text-muted-foreground">Falta receber {formatCents(balance)}.</p>}
            {!unknownPay && balance < 0 && <p role="alert" className="mt-3 text-sm text-destructive">Os pagamentos passam do total em {formatCents(-balance)}.</p>}
          </fieldset>
          <div className="mt-6 border-t pt-4"><Button type="button" size="lg" className="w-full bg-success text-success-foreground hover:bg-success/90 sm:w-auto" disabled={busy} onClick={() => void save()}>{busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Check className="mr-1 h-4 w-4" />}Finalizar venda</Button></div>
        </Section>
      </div>

      <Dialog open={changeOpen} onOpenChange={setChangeOpen}><DialogContent>
        <DialogHeader><DialogTitle>Calcular troco</DialogTitle></DialogHeader>
        <p className="text-sm">Falta receber: <strong>{formatCents(Math.max(0, unknownPay ? 0 : balance))}</strong></p>
        <Field label="Valor entregue pelo cliente (R$)" id="valor-entregue"><Input id="valor-entregue" autoFocus inputMode="decimal" value={cashGiven} onChange={(e) => setCashGiven(e.target.value)} /></Field>
        <p className="text-lg font-semibold">Troco: {formatCents(Math.max(0, (parseBRLToCents(cashGiven) ?? 0) - Math.max(0, unknownPay ? 0 : balance)))}</p>
      </DialogContent></Dialog>
      {logs && <LogsDialog id={id} gestao={gestao} onClose={() => setLogs(false)} />}
      {clientDialog && <ClientDialog client={clientDialog} storeId={store.id} onClose={() => setClientDialog(null)} onSaved={(client) => set({ client })} />}
    </div>
  );
}

const EVENT: Record<string, string> = { concluida: "Venda concluída", cancelada: "Venda cancelada", editada: "Venda editada", troca: "Troca/devolução", recebimento: "Recebimento", reembolso: "Reembolso", estorno: "Estorno" };
function LogsDialog({ id, gestao, onClose }: { id: string; gestao: boolean; onClose: () => void }) {
  const { store } = useStore();
  const q = useQuery({
    queryKey: ["sale-logs", store.id, id],
    queryFn: async () => {
      const r = gestao
        ? await supabase.from("sale_events").select("id, event, detail, created_at").eq("store_id", store.id).eq("sale_id", id).order("created_at", { ascending: false })
        : await supabase.from("historical_sale_events").select("id, event, detail, created_at").eq("store_id", store.id).eq("historical_sale_id", id).order("created_at", { ascending: false });
      if (r.error) throw r.error;
      return r.data ?? [];
    },
  });
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}><DialogContent className="max-h-[90dvh] overflow-y-auto">
      <DialogHeader><DialogTitle>Histórico da venda</DialogTitle></DialogHeader>
      {q.isLoading ? <p className="text-sm">Carregando…</p> : q.error ? <p role="alert" className="text-sm text-destructive">Não foi possível carregar o histórico.</p> : !q.data?.length ? <p className="text-sm text-muted-foreground">Nenhuma alteração feita no Gestão MLI.</p> : (
        <ul className="divide-y text-sm">{q.data.map((e) => { const x = e.detail as { reason?: string; total?: number } | null; return <li key={e.id} className="flex justify-between gap-3 py-2"><span>{EVENT[e.event] ?? e.event}{typeof x?.total === "number" ? ` · ${formatCents(toCents(x.total))}` : ""}{x?.reason ? ` · ${x.reason}` : ""}</span><span className="shrink-0 text-muted-foreground">{formatDateTime(e.created_at)}</span></li>; })}</ul>)}
    </DialogContent></Dialog>
  );
}

/** Sem id: cadastra. Com id: corrige o cadastro. */
function ClientDialog({ client, storeId, onClose, onSaved }: { client: Partial<Client>; storeId: string; onClose: () => void; onSaved: (id: string) => void }) {
  const qc = useQueryClient();
  const [c, setC] = useState({ name: client.name ?? "", whatsapp: client.whatsapp ?? "", document: client.document ?? "", email: client.email ?? "", address: client.address ?? "", birth_date: client.birth_date ?? "" });
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!c.name.trim()) { toast.error("Informe o nome do cliente."); return; }
    const birthError = birthDateError(c.birth_date, todayISO());
    if (birthError) { toast.error(birthError); return; }
    const v = (s: string) => s.trim() || null;
    const row = { name: c.name.trim(), whatsapp: v(c.whatsapp), document: v(c.document), email: v(c.email), address: v(c.address), birth_date: v(c.birth_date) };
    setBusy(true);
    const { data, error } = client.id
      ? await supabase.from("clients").update(row).eq("id", client.id).eq("store_id", storeId).select("id")
      : await supabase.from("clients").insert({ ...row, store_id: storeId }).select("id");
    if (error || !data?.length) { setBusy(false); toast.error("Não foi possível salvar o cliente."); return; }
    await qc.invalidateQueries({ queryKey: ["sale-edit-options"] });
    void qc.invalidateQueries({ queryKey: ["clients"] });
    void qc.invalidateQueries({ queryKey: ["birthdays", storeId] });
    toast.success(client.id ? "Cliente atualizado. Finalize a venda para o recibo sair com os dados novos." : "Cliente cadastrado.");
    onSaved(data[0]!.id);
    onClose();
  }
  const f = (k: keyof typeof c, label: string) => <Field label={label} id={`cli-${k}`}><Input id={`cli-${k}`} value={c[k]} maxLength={200} onChange={(e) => setC((x) => ({ ...x, [k]: e.target.value }))} /></Field>;
  return <Dialog open onOpenChange={(v) => !v && !busy && onClose()}><DialogContent><DialogHeader><DialogTitle>{client.id ? "Editar cliente" : "Novo cliente"}</DialogTitle></DialogHeader><div className="grid gap-3">{f("name", "Nome")}{f("whatsapp", "WhatsApp")}{f("document", "CPF/CNPJ")}{f("email", "E-mail")}{f("address", "Endereço")}<Field label="Data de nascimento" id="cli-birth_date"><Input id="cli-birth_date" type="date" max={todayISO()} value={c.birth_date} onChange={(e) => setC((x) => ({ ...x, birth_date: e.target.value }))} /></Field></div><DialogFooter><Button variant="outline" onClick={onClose} disabled={busy}>Voltar</Button><Button disabled={busy} onClick={() => void save()}>Salvar cliente</Button></DialogFooter></DialogContent></Dialog>;
}
