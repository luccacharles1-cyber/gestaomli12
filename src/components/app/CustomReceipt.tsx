import { useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Download, Eye, FilePlus2, FileText, Mail, MessageCircle, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import type { ContractTemplate } from "@/lib/finance";
import { storeHasReceiptTerms } from "@/lib/receipt-terms";
import { BlankCustomerReceipt } from "@/components/app/CustomerReceipt";
import {
  CUSTOM_RECEIPT_TYPE,
  EXAMPLE_RECEIPT,
  RECEIPT_BLOCKS,
  RECEIPT_BODY_MAX,
  RECEIPT_FIELDS,
  RECEIPT_NAME_MAX,
  customReceiptPdf,
  fillReceipt,
  parseReceipt,
  receiptValues,
  unknownFields,
  unsupportedChars,
} from "@/lib/custom-receipt";
import type { ReceiptDoc } from "@/lib/receipt-document";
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
import { Textarea } from "@/components/ui/textarea";

const selectClass = "h-9 w-full rounded-md border bg-background px-2 text-sm text-foreground";
const labelClass = "block space-y-1 text-xs text-muted-foreground";

/** Recibos criados por esta loja (a RLS de contract_templates isola cada loja). */
function useReceipts() {
  const { store, perms } = useStore();
  return useQuery({
    queryKey: ["receipt-templates", store.id],
    enabled: perms.viewContracts,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("contract_templates")
        .select("*")
        .eq("store_id", store.id)
        .eq("type", CUSTOM_RECEIPT_TYPE)
        .eq("active", true)
        .order("name");
      if (error) throw error;
      return data as ContractTemplate[];
    },
  });
}

const SAMPLE: ReceiptDoc = {
  number: "000123",
  date: "2026-01-15",
  seller: "",
  cancelled: false,
  notes: "",
  client: {
    name: "Maria Exemplo",
    phone: "(00) 90000-0000",
    document: "000.000.000-00",
    email: "maria@exemplo.com",
    address: "Rua Exemplo, 10",
    cep: "",
    city: "",
    state: "",
  },
  items: [
    {
      code: "",
      type: "Celular",
      name: "iPhone 15",
      imei: "000000000000000",
      condition: "Seminovo",
      storage: "128GB",
      color: "Preto",
      serial: "ABC123",
      battery: "90",
      cycles: "",
      brand: "",
      quantity: 1,
      unitCents: 350000,
      discountCents: 0,
      isPhone: true,
    },
  ],
  payments: [{ method: "PIX", details: "", amountCents: 200000, installments: "" }],
  tradeIn: {
    code: "",
    model: "iPhone 12",
    storage: "64GB",
    color: "Branco",
    battery: "82",
    imei1: "111111111111111",
    imei2: "",
    serial: "",
    condition: "Seminovo",
    valueCents: 150000,
  },
};

function Preview({ text, client, store }: { text: string; client: string; store: string }) {
  return (
    <div
      data-testid="receipt-preview"
      className="max-h-[55dvh] overflow-y-auto break-words rounded-md border bg-white p-5 text-xs leading-relaxed text-black"
    >
      {parseReceipt(text).map((b, n) => {
        if (b.kind === "gap") return <div key={n} className="h-2" />;
        if (b.kind === "rule") return <hr key={n} className="my-2 border-neutral-400" />;
        if (b.kind === "logo")
          return (
            <p
              key={n}
              className="mx-auto mb-2 w-28 rounded border border-dashed border-neutral-400 py-3 text-center text-neutral-600"
            >
              Logo da loja
            </p>
          );
        if (b.kind === "signatures")
          return (
            <div key={n} className="mt-10 grid grid-cols-2 gap-6 text-center">
              <p className="border-t border-black pt-1">{client || "Cliente"}</p>
              <p className="border-t border-black pt-1">{store}</p>
            </div>
          );
        if (b.kind === "heading")
          return (
            <p key={n} className="py-1 text-center text-sm font-bold">
              {b.text}
            </p>
          );
        return (
          <p key={n} className="whitespace-pre-wrap">
            {b.text}
          </p>
        );
      })}
    </div>
  );
}

function TextWarnings({ text, fields }: { text: string; fields: string[] }) {
  const unknown = unknownFields(text),
    chars = unsupportedChars(text);
  const list = [
    fields.length > 0 &&
      `Sem dados nesta venda: ${fields.join(", ")}. Preencha no texto ou deixe a linha para escrever à mão.`,
    unknown.length > 0 &&
      `Campo desconhecido: ${unknown.map((k) => `{{${k}}}`).join(", ")}. Use os botões para inserir os campos.`,
    chars.length > 0 && `Estes símbolos não saem no PDF: ${chars.join(" ")}`,
  ].filter((v): v is string => !!v);
  if (!list.length) return null;
  return (
    <ul
      role="status"
      className="list-disc space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 pl-7 text-sm"
    >
      {list.map((v) => (
        <li key={v}>{v}</li>
      ))}
    </ul>
  );
}

/** Botão "Criar recibo": editor de texto dos recibos próprios da loja. Com `control`, quem chama abre o recibo (menu Ferramentas de Vendas) e o botão não aparece. */
export function CreateReceipt({ control }: { control?: { open: boolean; onOpenChange: (open: boolean) => void } }) {
  const { store, perms } = useStore();
  const [own, setOwn] = useState(false);
  const open = control?.open ?? own;
  const setOpen = control?.onOpenChange ?? setOwn;
  if (!perms.viewContracts) return null;
  return (
    <>
      {!control && (
        <Button type="button" variant="outline" onClick={() => setOpen(true)}>
          <FilePlus2 className="mr-1 h-4 w-4" />
          Criar recibo
        </Button>
      )}
      {/* A DeLucca cria o recibo no mesmo modelo do "Recibo do cliente"; as outras lojas, em texto livre. */}
      {storeHasReceiptTerms(store.document) ? (
        <BlankCustomerReceipt open={open} onOpenChange={setOpen} />
      ) : (
        <StudioDialog open={open} onOpenChange={setOpen} />
      )}
    </>
  );
}

function StudioDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  // O rascunho fica aqui: fechar e abrir a janela não apaga o que foi digitado.
  const [saved, setSaved] = useState<Draft>(NEW);
  const [draft, setDraft] = useState<Draft>(NEW);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Clique fora não fecha: evita perder o texto digitado. */}
      <DialogContent
        className="max-h-[92dvh] max-w-5xl overflow-y-auto"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>Criar recibo</DialogTitle>
          <DialogDescription>
            Escreva o recibo do seu jeito. Os campos entre chaves são preenchidos com os dados de
            cada venda.
          </DialogDescription>
        </DialogHeader>
        <Studio saved={saved} setSaved={setSaved} draft={draft} setDraft={setDraft} />
      </DialogContent>
    </Dialog>
  );
}

type Draft = { id: string | null; version: number; name: string; body: string };
const NEW: Draft = { id: null, version: 0, name: "", body: "" };
type StudioProps = {
  saved: Draft;
  setSaved: Dispatch<SetStateAction<Draft>>;
  draft: Draft;
  setDraft: Dispatch<SetStateAction<Draft>>;
};

function Studio({ saved, setSaved, draft, setDraft }: StudioProps) {
  const { store } = useStore();
  const qc = useQueryClient();
  const { data, error, isLoading } = useReceipts();
  const { busy: exporting, view } = useReceiptDelivery();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: "switch"; to: Draft } | { kind: "remove" } | null>(
    null,
  );
  const area = useRef<HTMLTextAreaElement>(null);
  const dirty = draft.name !== saved.name || draft.body !== saved.body;
  const sample = useMemo(() => receiptValues(SAMPLE, store), [store]);
  const preview = fillReceipt(draft.body, sample).text;

  function load(to: Draft) {
    setSaved(to);
    setDraft(to);
    setConfirm(null);
  }
  function choose(id: string) {
    const t = data?.find((v) => v.id === id);
    const to: Draft = t ? { id: t.id, version: t.version, name: t.name, body: t.body } : NEW;
    if (dirty) setConfirm({ kind: "switch", to });
    else load(to);
  }
  function insert(text: string, ownLine: boolean) {
    const el = area.current,
      start = el?.selectionStart ?? draft.body.length,
      end = el?.selectionEnd ?? start;
    const before = draft.body.slice(0, start),
      after = draft.body.slice(end);
    const pre = ownLine && before && !before.endsWith("\n") ? "\n" : "",
      post = ownLine && text !== "# " && !after.startsWith("\n") ? "\n" : "";
    const next = before + pre + text + post + after;
    if (next.length > RECEIPT_BODY_MAX) {
      toast.error("O texto chegou ao tamanho máximo.");
      return;
    }
    setDraft((d) => ({ ...d, body: next }));
    const at = (before + pre + text + post).length;
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at, at);
    });
  }
  async function save() {
    const name = draft.name.trim();
    if (!name) {
      toast.error("Dê um nome ao recibo.");
      return;
    }
    if (!draft.body.trim()) {
      toast.error("Escreva o texto do recibo.");
      return;
    }
    if (
      data?.some((t) => t.id !== draft.id && t.name.trim().toLowerCase() === name.toLowerCase())
    ) {
      toast.error("Já existe um recibo com esse nome.");
      return;
    }
    setBusy(true);
    try {
      const table = supabase.from("contract_templates");
      const query = draft.id
        ? // A versão no filtro impede apagar sem querer a alteração de outra pessoa.
          table
            .update({ name, body: draft.body, version: draft.version + 1 })
            .eq("id", draft.id)
            .eq("store_id", store.id)
            .eq("version", draft.version)
            .eq("active", true)
        : table.insert({ store_id: store.id, type: CUSTOM_RECEIPT_TYPE, name, body: draft.body });
      const { data: row, error } = await query.select("id, version, name, body").maybeSingle();
      if (error) throw error;
      if (!row) {
        toast.error(
          "Este recibo foi alterado em outro lugar. Copie o seu texto e abra o recibo de novo.",
        );
        return;
      }
      load(row);
      toast.success("Recibo salvo. Ele já aparece nas vendas da loja.");
    } catch {
      toast.error("Não foi possível salvar o recibo.");
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ["receipt-templates", store.id] });
    }
  }
  async function remove() {
    if (!draft.id) return;
    setBusy(true);
    const { data: row, error } = await supabase
      .from("contract_templates")
      .update({ active: false })
      .eq("id", draft.id)
      .eq("store_id", store.id)
      .select("id")
      .maybeSingle();
    setBusy(false);
    if (error || !row) {
      toast.error("Não foi possível excluir o recibo.");
      return;
    }
    load(NEW);
    toast.success("Recibo excluído.");
    void qc.invalidateQueries({ queryKey: ["receipt-templates", store.id] });
  }

  if (error)
    return (
      <p role="alert" className="text-destructive">
        Não foi possível carregar os recibos.
      </p>
    );
  if (isLoading) return <p>Carregando recibos…</p>;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={labelClass}>
          Recibo
          <select
            className={selectClass}
            value={draft.id ?? ""}
            disabled={busy}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">Novo recibo</option>
            {data?.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          Nome do recibo
          <Input
            className="text-foreground"
            maxLength={RECEIPT_NAME_MAX}
            placeholder="Ex.: Recibo com garantia de 90 dias"
            value={draft.name}
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {RECEIPT_BLOCKS.map(([text, label]) => (
          <Button
            key={label}
            type="button"
            size="sm"
            variant="outline"
            onClick={() => insert(text, true)}
          >
            {label}
          </Button>
        ))}
        <select
          aria-label="Inserir dado da venda"
          className={`${selectClass} sm:w-56`}
          value=""
          onChange={(e) => {
            if (e.target.value) insert(`{{${e.target.value}}}`, false);
          }}
        >
          <option value="">Inserir dado da venda…</option>
          {RECEIPT_FIELDS.map((g) => (
            <optgroup key={g.group} label={g.group}>
              {g.fields.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {!draft.body && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setDraft((d) => ({ ...d, body: EXAMPLE_RECEIPT }))}
          >
            Começar com um exemplo
          </Button>
        )}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <label className={labelClass}>
          Texto do recibo
          <Textarea
            ref={area}
            className="h-[55dvh] resize-y font-mono text-sm text-foreground"
            maxLength={RECEIPT_BODY_MAX}
            placeholder="Escreva ou cole aqui o texto do seu recibo…"
            value={draft.body}
            onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))}
          />
        </label>
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Como vai ficar (dados de exemplo)</p>
          <Preview text={preview} client={SAMPLE.client.name} store={store.name} />
        </div>
      </div>
      <TextWarnings text={draft.body} fields={[]} />
      {confirm && (
        <div
          role="alertdialog"
          aria-label="Confirmar"
          className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/50 p-3 text-sm"
        >
          <p className="mr-auto">
            {confirm.kind === "remove"
              ? `Excluir o recibo "${saved.name}"? Ele deixa de aparecer nas vendas.`
              : "Há alterações não salvas neste recibo."}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={() => setConfirm(null)}>
            Voltar
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => {
              if (confirm.kind === "remove") void remove();
              else load(confirm.to);
            }}
          >
            {confirm.kind === "remove" ? "Excluir" : "Descartar alterações"}
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-2 border-t pt-4">
        <Button type="button" disabled={busy || !dirty} onClick={() => void save()}>
          {busy ? "Salvando…" : "Salvar recibo"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={exporting || !draft.body.trim()}
          onClick={() =>
            void view(async () =>
              customReceiptPdf(
                preview,
                { store: store.name, client: SAMPLE.client.name },
                /\{\{\s*logo\s*\}\}/.test(preview)
                  ? await loadReceiptLogo(store.logo_path, "original")
                  : null,
              ),
            )
          }
        >
          <Eye className="mr-1 h-4 w-4" />
          Ver PDF de exemplo
        </Button>
        {draft.id && (
          <Button
            type="button"
            variant="ghost"
            className="text-destructive"
            disabled={busy}
            onClick={() => setConfirm({ kind: "remove" })}
          >
            <Trash2 className="mr-1 h-4 w-4" />
            Excluir
          </Button>
        )}
      </div>
    </div>
  );
}

/** Na venda: preenche um recibo da loja e envia. A DeLucca tem o recibo dela; aqui só aparece se ela criar outro. */
export function StoreReceipt({
  source,
  offerCreate = true,
}: {
  source: ReceiptSource;
  offerCreate?: boolean;
}) {
  const { store, perms } = useStore();
  const [open, setOpen] = useState(false);
  const [studio, setStudio] = useState(false);
  const { data } = useReceipts();
  const ownTerms = storeHasReceiptTerms(store.document);
  if (!perms.viewContracts || !data) return null;
  return (
    <>
      {data.length > 0 ? (
        <Button
          type="button"
          size="sm"
          variant={ownTerms ? "outline" : "default"}
          onClick={() => setOpen(true)}
        >
          <FileText className="mr-1 h-4 w-4" />
          Recibo da loja
        </Button>
      ) : offerCreate && !ownTerms ? (
        <Button type="button" size="sm" variant="outline" onClick={() => setStudio(true)}>
          <FilePlus2 className="mr-1 h-4 w-4" />
          Criar recibo
        </Button>
      ) : null}
      <StudioDialog open={studio} onOpenChange={setStudio} />
      <Dialog open={open && data.length > 0} onOpenChange={setOpen}>
        <DialogContent
          className="max-h-[92dvh] max-w-5xl overflow-y-auto"
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>Recibo da loja</DialogTitle>
            <DialogDescription>
              Confira o texto antes de enviar. O que você mudar aqui vale só para esta venda.
            </DialogDescription>
          </DialogHeader>
          {open && data.length > 0 && <FillReceipt source={source} receipts={data} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function FillReceipt({
  source,
  receipts,
}: {
  source: ReceiptSource;
  receipts: ContractTemplate[];
}) {
  const { store } = useStore();
  const { data, error, isLoading } = useReceiptDoc(source, store.id);
  const [id, setId] = useState(receipts[0]!.id);
  const receipt = receipts.find((r) => r.id === id) ?? receipts[0]!;
  if (error)
    return (
      <p role="alert" className="text-destructive">
        Não foi possível carregar os dados da venda.
      </p>
    );
  if (isLoading || !data) return <p>Carregando dados da venda…</p>;
  return (
    <div className="space-y-4">
      {receipts.length > 1 && (
        <label className={labelClass}>
          Recibo
          <select
            className={selectClass}
            value={receipt.id}
            onChange={(e) => setId(e.target.value)}
          >
            {receipts.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <Filled key={`${receipt.id}-${receipt.version}`} receipt={receipt} doc={data} />
    </div>
  );
}

function Filled({ receipt, doc }: { receipt: ContractTemplate; doc: ReceiptDoc }) {
  const { store } = useStore();
  const [{ text: initial, missing }] = useState(() =>
    fillReceipt(receipt.body, receiptValues(doc, store)),
  );
  const [text, setText] = useState(initial);
  const [phone, setPhone] = useState(doc.client.phone);
  const [email, setEmail] = useState(doc.client.email);
  const { busy, ...delivery } = useReceiptDelivery();
  const filename = `recibo-${doc.number || "venda"}.pdf`;
  const message = `Olá, ${doc.client.name.trim().split(/\s+/)[0] ?? ""}! Segue o recibo da sua compra na ${store.name}. Obrigado pela preferência!`;
  const make = async () =>
    customReceiptPdf(
      text,
      { store: store.name, client: doc.client.name },
      /\{\{\s*logo\s*\}\}/.test(text) ? await loadReceiptLogo(store.logo_path, "original") : null,
      `Recibo ${doc.number}`,
    );
  const off = busy || !text.trim();
  return (
    <>
      {doc.cancelled && (
        <p
          role="alert"
          className="rounded-md border border-destructive/50 p-3 text-sm text-destructive"
        >
          Esta venda foi cancelada.
        </p>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <label className={labelClass}>
          Texto do recibo
          <Textarea
            className="h-[50dvh] resize-y font-mono text-sm text-foreground"
            maxLength={RECEIPT_BODY_MAX * 2}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Como vai ficar</p>
          <Preview text={text} client={doc.client.name} store={store.name} />
        </div>
      </div>
      <TextWarnings text={text} fields={text === initial ? missing : []} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={labelClass}>
          WhatsApp do cliente
          <Input
            className="text-foreground"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </label>
        <label className={labelClass}>
          E-mail do cliente
          <Input
            className="text-foreground"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
      </div>
      <div className="flex flex-wrap gap-2 border-t pt-4">
        <Button
          type="button"
          disabled={off}
          onClick={() => void delivery.whatsapp(make, filename, phone, message)}
        >
          <MessageCircle className="mr-1 h-4 w-4" />
          Enviar pelo WhatsApp
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={off}
          onClick={() =>
            void delivery.email(
              make,
              filename,
              email,
              `Recibo ${doc.number} - ${store.name}`,
              message,
            )
          }
        >
          <Mail className="mr-1 h-4 w-4" />
          Enviar por e-mail
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={off}
          onClick={() => void delivery.view(make)}
        >
          <Eye className="mr-1 h-4 w-4" />
          Ver recibo
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={off}
          onClick={() => void delivery.download(make, filename)}
        >
          <Download className="mr-1 h-4 w-4" />
          Baixar recibo
        </Button>
      </div>
    </>
  );
}
