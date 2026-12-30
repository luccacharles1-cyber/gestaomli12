import { useState, type ReactNode } from "react";
import { Download, Eye, FileText, Mail, MessageCircle, Plus, Trash2 } from "lucide-react";
import { useStore } from "@/lib/store-context";
import { centsToInput, parseBRLToCents } from "@/lib/money";
import { storeHasReceiptTerms, WARRANTY_TERMS, type WarrantyTermId } from "@/lib/receipt-terms";
import { todayISO } from "@/lib/format";
import {
  blankItem,
  blankReceipt,
  defaultTerm,
  itemOfKind,
  purchaseTermPdf,
  receiptMoney,
  receiptTotals,
  receiptWarnings,
  saleReceiptPdf,
  type ItemKind,
  type ReceiptDoc,
  type TradeIn,
} from "@/lib/receipt-document";
import { loadReceiptLogo, useReceiptDelivery } from "@/lib/receipt-delivery";
import { useReceiptDoc, type ReceiptSource } from "@/lib/receipt-loader";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

const METHODS = [
  "PIX",
  "DINHEIRO",
  "CARTAO DE CREDITO",
  "CARTAO DE DEBITO",
  "CREDIARIO",
  "TRANSFERENCIA",
  "OUTRO",
];
const EMPTY_TRADE_IN: TradeIn = {
  code: "",
  model: "",
  storage: "",
  color: "",
  battery: "",
  imei1: "",
  imei2: "",
  serial: "",
  condition: "SEMINOVO",
  valueCents: 0,
};
const selectClass = "h-9 w-full rounded-md border bg-background px-2 text-sm";

/** Recibo do cliente com o termo de garantia do tipo de compra. Só aparece para a loja dona dos termos. */
export function CustomerReceipt({ source }: { source: ReceiptSource }) {
  const { store, perms } = useStore();
  const [open, setOpen] = useState(false);
  if (!perms.viewContracts || !storeHasReceiptTerms(store.document)) return null;
  return (
    <>
      <Button type="button" size="sm" onClick={() => setOpen(true)}>
        <FileText className="mr-1 h-4 w-4" />
        Recibo do cliente
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Recibo do cliente</DialogTitle>
            <DialogDescription>
              Confira os dados e o termo de garantia antes de enviar.
            </DialogDescription>
          </DialogHeader>
          {open && <Loader source={source} storeId={store.id} logoPath={store.logo_path} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** O mesmo recibo do cliente, aberto pelo menu Ações da lista de vendas (ver, baixar, WhatsApp e e-mail). */
export function CustomerReceiptDialog({ source, title, onClose }: { source: ReceiptSource; title: string; onClose: () => void }) {
  const { store } = useStore();
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Confira os dados. Nada é enviado sozinho: use os botões no fim da tela.
          </DialogDescription>
        </DialogHeader>
        <Loader source={source} storeId={store.id} logoPath={store.logo_path} />
      </DialogContent>
    </Dialog>
  );
}

/**
 * "Criar recibo" da DeLucca: o mesmo editor e o mesmo PDF do "Recibo do cliente", em branco e com a
 * data de hoje. Só gera o PDF: não registra venda nem mexe em estoque ou caixa.
 */
export function BlankCustomerReceipt({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const { store } = useStore();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Clique fora não fecha: evita perder o que foi digitado. */}
      <DialogContent
        className="max-h-[90dvh] max-w-3xl overflow-y-auto"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>Criar recibo</DialogTitle>
          <DialogDescription>
            Preencha os dados da venda. O recibo só é gerado em PDF: nenhuma venda é registrada e o
            estoque e o caixa não mudam.
          </DialogDescription>
        </DialogHeader>
        {open && <Editor initial={blankReceipt(todayISO())} logoPath={store.logo_path} blank />}
      </DialogContent>
    </Dialog>
  );
}

function Loader({
  source,
  storeId,
  logoPath,
}: {
  source: ReceiptSource;
  storeId: string;
  logoPath: string | null;
}) {
  const { data, error, isLoading } = useReceiptDoc(source, storeId);
  if (error)
    return (
      <p role="alert" className="text-destructive">
        Não foi possível carregar os dados da venda.
      </p>
    );
  if (isLoading || !data) return <p>Carregando dados da venda…</p>;
  return <Editor initial={data} logoPath={logoPath} />;
}

function Field({
  label,
  value,
  onChange,
  className,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  className?: string;
}) {
  return (
    <label className={`block space-y-1 text-xs text-muted-foreground ${className ?? ""}`}>
      {label}
      <Input className="text-foreground" value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}
function MoneyField({
  label,
  cents,
  onChange,
}: {
  label: string;
  cents: number;
  onChange: (v: number) => void;
}) {
  const [text, setText] = useState(cents ? centsToInput(cents) : "");
  const invalid = !!text.trim() && parseBRLToCents(text) == null;
  return (
    <label className="block space-y-1 text-xs text-muted-foreground">
      {label}
      <Input
        className="text-foreground"
        inputMode="decimal"
        aria-invalid={invalid}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onChange(parseBRLToCents(e.target.value) ?? 0);
        }}
      />
      {invalid && (
        <span role="alert" className="text-destructive">
          Valor inválido
        </span>
      )}
    </label>
  );
}
function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3 border-t pt-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function QuantityField({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  const invalid = !/^\d+$/.test(text.trim()) || Number(text) < 1;
  return (
    <label className="block space-y-1 text-xs text-muted-foreground">
      Quantidade
      <Input
        className="text-foreground"
        inputMode="numeric"
        aria-invalid={invalid}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const v = e.target.value.trim();
          onChange(/^\d+$/.test(v) ? Number(v) : 0);
        }}
      />
      {invalid && (
        <span role="alert" className="text-destructive">
          Quantidade inválida
        </span>
      )}
    </label>
  );
}

type PaymentRow = ReceiptDoc["payments"][number] & { key: string };
type ItemRow = ReceiptDoc["items"][number] & { key: string };
const withKey = <T,>(v: T) => ({ ...v, key: crypto.randomUUID() });
function Editor({
  initial,
  logoPath,
  blank = false,
}: {
  initial: ReceiptDoc;
  logoPath: string | null;
  /** Recibo criado do zero: produtos e data editáveis. */
  blank?: boolean;
}) {
  const [base, setBase] = useState(initial);
  const [items, setItems] = useState<ItemRow[]>(() => initial.items.map(withKey));
  const [payments, setPayments] = useState<PaymentRow[]>(() => initial.payments.map(withKey));
  const [choice, setChoice] = useState<WarrantyTermId | "auto" | "none">("auto");
  const doc: ReceiptDoc = {
    ...base,
    items: items.map(({ key: _key, ...i }) => i),
    payments: payments.map(({ key: _key, ...p }) => p),
  };
  const auto = defaultTerm(doc);
  const term = choice === "auto" ? auto : choice === "none" ? null : choice;
  const warnings = receiptWarnings(doc);
  const totals = receiptTotals(doc);
  const client = (patch: Partial<ReceiptDoc["client"]>) =>
    setBase((b) => ({ ...b, client: { ...b.client, ...patch } }));
  const item = (key: string, patch: Partial<ItemRow>) =>
    setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  const addItem = (kind: ItemKind) => setItems((list) => [...list, withKey(blankItem(kind))]);
  const trade = (patch: Partial<TradeIn>) =>
    setBase((b) => ({ ...b, tradeIn: b.tradeIn && { ...b.tradeIn, ...patch } }));
  const payment = (key: string, patch: Partial<PaymentRow>) =>
    setPayments((list) => list.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  const { busy, ...delivery } = useReceiptDelivery();
  async function build(kind: "sale" | "purchase") {
    const logo = kind === "purchase" || term ? await loadReceiptLogo(logoPath, "preto") : null;
    return kind === "sale" ? saleReceiptPdf(doc, term, logo) : purchaseTermPdf(doc, logo);
  }
  const filename = `recibo-${doc.number || "venda"}.pdf`;
  const message = `Olá, ${doc.client.name.trim().split(/\s+/)[0] ?? ""}! Segue o recibo da sua compra na DeLucca${term ? ", com o termo de garantia" : ""}. Obrigado pela preferência!`;
  const sale = () => build("sale");
  const view = (kind: "sale" | "purchase") => delivery.view(() => build(kind));
  const download = () => delivery.download(sale, filename);
  const whatsapp = () => delivery.whatsapp(sale, filename, doc.client.phone, message);
  const email = () =>
    delivery.email(sale, filename, doc.client.email, `Recibo ${doc.number} - DeLucca`, message);

  return (
    <div className="space-y-4">
      <Section title="Termo de garantia">
        <select
          aria-label="Termo de garantia"
          className={selectClass}
          value={choice}
          onChange={(e) => setChoice(e.target.value as typeof choice)}
        >
          <option value="auto">
            Automático: {auto ? WARRANTY_TERMS[auto].label : "sem termo (venda sem celular)"}
          </option>
          {Object.entries(WARRANTY_TERMS).map(([id, t]) => (
            <option key={id} value={id}>
              {t.label}
            </option>
          ))}
          <option value="none">Sem termo</option>
        </select>
      </Section>
      <Section title="Cliente">
        <div className="grid gap-3 sm:grid-cols-2">
          {blank && (
            <label className="block space-y-1 text-xs text-muted-foreground">
              Data
              <Input
                type="date"
                className="text-foreground"
                value={doc.date}
                onChange={(e) => setBase((b) => ({ ...b, date: e.target.value }))}
              />
            </label>
          )}
          <Field label="Nome" value={doc.client.name} onChange={(name) => client({ name })} />
          <Field
            label="WhatsApp"
            value={doc.client.phone}
            onChange={(phone) => client({ phone })}
          />
          <Field
            label="CPF"
            value={doc.client.document}
            onChange={(document) => client({ document })}
          />
          <Field label="E-mail" value={doc.client.email} onChange={(v) => client({ email: v })} />
          <Field
            label="Endereço, número e bairro"
            value={doc.client.address}
            onChange={(address) => client({ address })}
          />
          <Field label="CEP" value={doc.client.cep} onChange={(cep) => client({ cep })} />
          <Field label="Cidade" value={doc.client.city} onChange={(city) => client({ city })} />
          <Field label="Estado" value={doc.client.state} onChange={(state) => client({ state })} />
          <Field
            label="Vendedor"
            value={doc.seller}
            onChange={(seller) => setBase((b) => ({ ...b, seller }))}
          />
          <Field
            label="Número do recibo"
            value={doc.number}
            onChange={(number) => setBase((b) => ({ ...b, number }))}
          />
        </div>
      </Section>
      <Section
        title="Produtos"
        action={
          blank && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => addItem("aparelho")}>
                <Plus className="mr-1 h-4 w-4" />
                Aparelho
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => addItem("acessorio")}
              >
                <Plus className="mr-1 h-4 w-4" />
                Acessório
              </Button>
            </div>
          )
        }
      >
        {blank && !items.length && (
          <p className="text-sm text-muted-foreground">Nenhum produto adicionado.</p>
        )}
        {items.map((i) => (
          <div key={i.key} className="space-y-2 text-sm">
            {blank ? (
              <div className="space-y-2 rounded-md border p-3">
                <div className="grid grid-cols-[1fr_auto] items-end gap-2">
                  <label className="block space-y-1 text-xs text-muted-foreground">
                    Tipo
                    <select
                      aria-label="Tipo do produto"
                      className={`${selectClass} text-foreground`}
                      value={i.isPhone ? "aparelho" : "acessorio"}
                      onChange={(e) =>
                        setItems((list) =>
                          list.map((x) =>
                            x.key === i.key
                              ? { ...itemOfKind(x, e.target.value as ItemKind), key: x.key }
                              : x,
                          ),
                        )
                      }
                    >
                      <option value="aparelho">Aparelho</option>
                      <option value="acessorio">Acessório</option>
                    </select>
                  </label>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label="Remover produto"
                    onClick={() => setItems((l) => l.filter((x) => x.key !== i.key))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                <Field
                  label="Nome do produto"
                  value={i.name}
                  onChange={(name) => item(i.key, { name })}
                />
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <QuantityField
                    value={i.quantity}
                    onChange={(quantity) => item(i.key, { quantity })}
                  />
                  <MoneyField
                    label="Valor unitário (R$)"
                    cents={i.unitCents}
                    onChange={(unitCents) => item(i.key, { unitCents })}
                  />
                  <MoneyField
                    label="Desconto (R$)"
                    cents={i.discountCents}
                    onChange={(discountCents) => item(i.key, { discountCents })}
                  />
                  <p className="self-end pb-2 text-right font-medium">
                    {receiptMoney(i.unitCents * i.quantity - i.discountCents)}
                  </p>
                </div>
                {!i.isPhone && (
                  <Field label="Código" value={i.code} onChange={(code) => item(i.key, { code })} />
                )}
              </div>
            ) : (
              <p className="flex justify-between gap-3">
                <span>
                  {i.quantity > 1 ? `${i.quantity}x ` : ""}
                  {i.name}
                </span>
                <span>{receiptMoney(i.unitCents * i.quantity - i.discountCents)}</span>
              </p>
            )}
            {i.isPhone && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <label className="block space-y-1 text-xs text-muted-foreground">
                  Condição
                  <select
                    className={`${selectClass} text-foreground`}
                    value={
                      /^(novo|lacrado)$/i.test(i.condition) ? "NOVO" : i.condition ? "SEMINOVO" : ""
                    }
                    onChange={(e) => item(i.key, { condition: e.target.value })}
                  >
                    <option value="">Escolher</option>
                    <option value="NOVO">Novo (lacrado)</option>
                    <option value="SEMINOVO">Seminovo</option>
                  </select>
                </label>
                <Field label="IMEI" value={i.imei} onChange={(imei) => item(i.key, { imei })} />
                <Field
                  label="Capacidade"
                  value={i.storage}
                  onChange={(storage) => item(i.key, { storage })}
                />
                <Field label="Cor" value={i.color} onChange={(color) => item(i.key, { color })} />
                <Field
                  label="Número de série"
                  value={i.serial}
                  onChange={(serial) => item(i.key, { serial })}
                />
                <Field
                  label="Saúde da bateria"
                  value={i.battery}
                  onChange={(battery) => item(i.key, { battery })}
                />
                <Field
                  label="Ciclos da bateria"
                  value={i.cycles}
                  onChange={(cycles) => item(i.key, { cycles })}
                />
                <Field label="Código" value={i.code} onChange={(code) => item(i.key, { code })} />
                {blank && (
                  <Field
                    label="Marca"
                    value={i.brand}
                    onChange={(brand) => item(i.key, { brand })}
                  />
                )}
              </div>
            )}
          </div>
        ))}
      </Section>
      <Section
        title="Pagamento"
        action={
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              setPayments((l) => [
                ...l,
                {
                  key: crypto.randomUUID(),
                  method: "PIX",
                  details: "",
                  amountCents: Math.max(0, totals.total - totals.paid),
                  installments: "",
                },
              ])
            }
          >
            <Plus className="mr-1 h-4 w-4" />
            Adicionar
          </Button>
        }
      >
        {payments.map((p) => (
          <div key={p.key} className="grid grid-cols-[1fr_1fr_5rem_auto] items-end gap-2">
            <label className="block space-y-1 text-xs text-muted-foreground">
              Forma
              <select
                className={`${selectClass} text-foreground`}
                value={p.method}
                onChange={(e) =>
                  payment(p.key, {
                    method: e.target.value,
                    installments:
                      e.target.value === "CARTAO DE CREDITO" ? p.installments || "1" : "",
                  })
                }
              >
                {METHODS.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </label>
            <MoneyField
              label="Valor (R$)"
              cents={p.amountCents}
              onChange={(amountCents) => payment(p.key, { amountCents })}
            />
            <Field
              label="Parcelas"
              value={p.installments}
              onChange={(installments) => payment(p.key, { installments })}
            />
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="Remover pagamento"
              onClick={() => setPayments((l) => l.filter((x) => x.key !== p.key))}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        ))}
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={!!doc.tradeIn}
            onChange={(e) =>
              setBase((b) => ({ ...b, tradeIn: e.target.checked ? EMPTY_TRADE_IN : null }))
            }
          />
          O cliente entregou um aparelho como parte do pagamento
        </label>
        {doc.tradeIn && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Field
              label="Modelo"
              value={doc.tradeIn.model}
              onChange={(model) => trade({ model })}
            />
            <Field
              label="Capacidade"
              value={doc.tradeIn.storage}
              onChange={(storage) => trade({ storage })}
            />
            <Field label="Cor" value={doc.tradeIn.color} onChange={(color) => trade({ color })} />
            <Field
              label="IMEI 1"
              value={doc.tradeIn.imei1}
              onChange={(imei1) => trade({ imei1 })}
            />
            <Field
              label="IMEI 2"
              value={doc.tradeIn.imei2}
              onChange={(imei2) => trade({ imei2 })}
            />
            <Field
              label="Número de série"
              value={doc.tradeIn.serial}
              onChange={(serial) => trade({ serial })}
            />
            <Field
              label="Saúde da bateria"
              value={doc.tradeIn.battery}
              onChange={(battery) => trade({ battery })}
            />
            <Field label="Código" value={doc.tradeIn.code} onChange={(code) => trade({ code })} />
            <MoneyField
              label="Valor do aparelho (R$)"
              cents={doc.tradeIn.valueCents}
              onChange={(valueCents) => trade({ valueCents })}
            />
          </div>
        )}
        <p className="flex justify-between text-sm font-medium">
          <span>Venda {receiptMoney(totals.total)}</span>
          <span>Pagamentos {receiptMoney(totals.paid)}</span>
        </p>
      </Section>
      <Section title="Observação">
        <textarea
          aria-label="Observação"
          rows={2}
          className="w-full rounded-md border bg-background p-2 text-sm"
          value={doc.notes}
          onChange={(e) => setBase((b) => ({ ...b, notes: e.target.value }))}
        />
      </Section>
      {warnings.length > 0 && (
        <ul
          role="status"
          className="list-disc space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 pl-7 text-sm"
        >
          {warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2 border-t pt-4">
        <Button type="button" disabled={busy} onClick={() => void whatsapp()}>
          <MessageCircle className="mr-1 h-4 w-4" />
          Enviar pelo WhatsApp
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void email()}>
          <Mail className="mr-1 h-4 w-4" />
          Enviar por e-mail
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void view("sale")}>
          <Eye className="mr-1 h-4 w-4" />
          Ver recibo
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void download()}>
          <Download className="mr-1 h-4 w-4" />
          Baixar recibo
        </Button>
        {doc.tradeIn && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void view("purchase")}
          >
            <FileText className="mr-1 h-4 w-4" />
            Termo de compra
          </Button>
        )}
      </div>
    </div>
  );
}
