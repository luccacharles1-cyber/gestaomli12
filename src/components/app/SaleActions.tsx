import { useRef, useState, type PointerEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { ArrowLeftRight, Ban, Camera, ChevronDown, Ellipsis, FileText, FolderOpen, Grid3x3, List, Loader2, Mail, MessageCircle, Pencil, PenLine, Printer, Receipt, Settings, SquarePen, Trash2, Truck, Upload } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { saleDocuments } from "@/lib/sale-documents.functions";
import { fiscalFileUrl, fiscalSaleDocuments, type FiscalDocRow } from "@/lib/fiscal.functions";
import { FISCAL_STATUS_LABEL } from "@/lib/fiscal";
import { loadReceiptDoc, type ReceiptSource } from "@/lib/receipt-loader";
import { storeHasReceiptTerms } from "@/lib/receipt-terms";
import { FILE_MAX, FILE_TYPES, SIGNATURE, safeFileName, shownFileName, ticketLines, ticketPdf, type SaleListRow } from "@/lib/sale-actions";
import { CustomerReceiptDialog } from "@/components/app/CustomerReceipt";
import { ReceiptView } from "@/components/app/SaleDocuments";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

type Row = Pick<SaleListRow, "kind" | "id" | "code" | "client" | "balanceCents" | "status">;
type Open = { kind: "recibo"; title: string; source: ReceiptSource } | { kind: "arquivos" } | { kind: "assinar" } | { kind: "cancelar" };
const msg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
const folderOf = (storeId: string, saleId: string) => `${storeId}/sales/${saleId}`;

async function historicalSource(storeId: string, id: string): Promise<ReceiptSource> {
  const { data, error } = await supabase.from("historical_sales").select("*, historical_sale_items(*)").eq("store_id", storeId).eq("id", id).maybeSingle();
  if (error || !data) throw new Error("Não foi possível carregar a venda.");
  return { sale: data };
}

/** Assinatura guardada nos arquivos da venda, em data URL para o PDF. */
async function signatureOf(storeId: string, saleId: string): Promise<string | null> {
  const list = await supabase.storage.from("store-files").list(folderOf(storeId, saleId), { limit: 100, sortBy: { column: "name", order: "desc" } });
  const file = list.data?.find((f) => shownFileName(f.name) === SIGNATURE);
  if (!file) return null;
  const { data } = await supabase.storage.from("store-files").download(`${folderOf(storeId, saleId)}/${file.name}`);
  if (!data) return null;
  return await new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => resolve(null);
    r.readAsDataURL(data);
  });
}

/** Ações da venda: menu "Ações" na página da venda; na lista (`icons`), os quatro botões redondos do Mercado Phone. */
export function SaleActionsMenu({ row, onCancelled, icons = false }: { row: Row; onCancelled?: () => void; icons?: boolean }) {
  const { store, perms } = useStore();
  const navigate = useNavigate();
  const docsFn = useServerFn(saleDocuments);
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const gestao = row.kind === "gestao";
  const active = row.status === "concluida";
  const canEdit = active && (gestao ? perms.registerSales : perms.manageTeam);
  const canChange = active && (gestao ? perms.registerSales && perms.cancelSales : perms.manageTeam);
  const canFiles = perms.registerSales || perms.manageTeam;

  async function source(): Promise<ReceiptSource> {
    if (!gestao) return historicalSource(store.id, row.id);
    const found = (await docsFn({ data: { storeId: store.id, saleId: row.id } }))[0];
    if (!found?.hasReceipt) throw new Error("Esta venda não tem recibo.");
    return { receipt: found.receipt };
  }
  async function receipt(title: string) {
    setBusy(true);
    try { setOpen({ kind: "recibo", title, source: await source() }); } catch (e) { toast.error(msg(e, "Não foi possível abrir o recibo.")); } finally { setBusy(false); }
  }
  async function print(kind: "recibo" | "delivery") {
    const tab = window.open("", "_blank");
    if (!tab) { toast.error("O navegador bloqueou a nova aba. Libere os pop-ups e tente de novo."); return; }
    tab.opener = null;
    setBusy(true);
    try {
      const src = await source();
      const [doc, details, signature] = await Promise.all([
        loadReceiptDoc(src, store.id),
        gestao ? supabase.from("sales").select("balance, delivery_type").eq("id", row.id).maybeSingle() : null,
        signatureOf(store.id, row.id),
      ]);
      const lines = ticketLines(kind, doc, store, {
        balanceCents: gestao ? Math.round(Number(details?.data?.balance ?? 0) * 100) : null,
        ...(details?.data?.delivery_type ? { deliveryType: details.data.delivery_type } : {}),
        ...("sale" in src && src.sale.payment_method ? { paymentText: src.sale.payment_method } : {}),
      });
      const pdf = await ticketPdf(lines, kind === "recibo" ? signature : null);
      pdf.autoPrint();
      tab.location.href = String(pdf.output("bloburl"));
    } catch (e) { tab.close(); toast.error(msg(e, "Não foi possível gerar o documento.")); } finally { setBusy(false); }
  }
  const details = () => (gestao ? navigate({ to: "/app/vendas/$id", params: { id: row.id } }) : navigate({ to: "/app/vendas/historico/$id", params: { id: row.id } }));
  const edit = (modo?: "troca") => navigate({ to: "/app/vendas/editar/$tipo/$id", params: { tipo: gestao ? "gestao" : "mercado-phone", id: row.id }, search: { modo } });
  if (row.kind === "mercado_phone_cancelada") return null;

  const send = perms.viewContracts && <>
    <DropdownMenuItem onSelect={() => void receipt("Enviar por WhatsApp")}><MessageCircle />WhatsApp</DropdownMenuItem>
    <DropdownMenuItem onSelect={() => void receipt("Enviar por e-mail")}><Mail />Enviar por e-mail</DropdownMenuItem>
  </>;
  const receipts = <>
    <DropdownMenuItem onSelect={() => void receipt("Recibo do cliente")}><FileText />Recibo</DropdownMenuItem>
    <DropdownMenuItem onSelect={() => void print("recibo")}><Receipt />Recibo 80mm</DropdownMenuItem>
  </>;
  const delivery = perms.viewContracts && <DropdownMenuItem onSelect={() => void print("delivery")}><Truck />Imprimir delivery</DropdownMenuItem>;
  const files = <>
    <DropdownMenuItem onSelect={() => setOpen({ kind: "arquivos" })}><FolderOpen />Arquivos</DropdownMenuItem>
    <DropdownMenuItem disabled={!canFiles || !active} onSelect={() => setOpen({ kind: "assinar" })}><PenLine />Assinar</DropdownMenuItem>
  </>;
  const danger = <>
    <DropdownMenuItem disabled={!canChange} onSelect={() => void edit("troca")}><ArrowLeftRight />Devolução/Troca</DropdownMenuItem>
    <DropdownMenuItem disabled={!active || !(gestao ? perms.cancelSales : perms.manageTeam)} className="text-destructive" onSelect={() => setOpen({ kind: "cancelar" })}><Ban />Cancelar a venda</DropdownMenuItem>
  </>;
  const heading = (text: string) => <DropdownMenuLabel className="text-xs text-muted-foreground">{text}</DropdownMenuLabel>;
  const round = "h-8 w-8 shrink-0 rounded-full";

  return (
    <>
      {icons ? (
        <div className="flex gap-1">
          <Button variant="outline" size="icon" className={round} disabled={!canEdit} title="Editar" aria-label={`Editar a venda ${row.code}`} onClick={() => void edit()}><SquarePen className="h-4 w-4" /></Button>
          {perms.viewContracts && <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" size="icon" className={round} disabled={busy} title="Recibo" aria-label={`Recibo da venda ${row.code}`}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Receipt className="h-4 w-4" />}</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="start">{receipts}</DropdownMenuContent>
          </DropdownMenu>}
          <Button variant="outline" size="icon" className={round} title="Detalhes" aria-label={`Detalhes da venda ${row.code}`} onClick={() => void details()}><List className="h-4 w-4" /></Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" size="icon" className={round} disabled={busy} title="Mais ações" aria-label={`Mais ações da venda ${row.code}`}><Ellipsis className="h-4 w-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-[70dvh] w-64 overflow-y-auto">
              {heading("Venda")}{send}{danger}
              <DropdownMenuSeparator />{heading("Documentos")}{delivery}{files}
              {(perms.registerSales || perms.viewContracts) && <><DropdownMenuSeparator />{heading("Nota fiscal")}<InvoiceItems row={row} onFiles={() => setOpen({ kind: "arquivos" })} /></>}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" disabled={busy} aria-label={`Ações da venda ${row.code}`}>{busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Grid3x3 className="mr-1 h-4 w-4" />}Ações<ChevronDown className="ml-1 h-3 w-3" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem disabled={!canEdit} onSelect={() => void edit()}><Pencil />Editar</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void details()}><List />Detalhes</DropdownMenuItem>
            {send}
            {perms.viewContracts && <><DropdownMenuSeparator />{heading("Documentos")}{receipts}{delivery}</>}
            {files}
            <DropdownMenuSeparator />{heading("Atenção")}{danger}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {open?.kind === "recibo" && (storeHasReceiptTerms(store.document) || !("receipt" in open.source)
        ? <CustomerOrDetails source={open.source} title={open.title} onClose={() => setOpen(null)} onDetails={() => void details()} />
        : <Dialog open onOpenChange={(v) => !v && setOpen(null)}><DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto"><DialogHeader><DialogTitle>{open.title}</DialogTitle><DialogDescription>Recibo de venda, sem valor fiscal.</DialogDescription></DialogHeader><ReceiptView receipt={open.source.receipt} /></DialogContent></Dialog>)}
      {open?.kind === "arquivos" && <FilesDialog row={row} canWrite={canFiles && active} onClose={() => setOpen(null)} />}
      {open?.kind === "assinar" && <SignDialog row={row} onClose={() => setOpen(null)} />}
      {open?.kind === "cancelar" && <CancelDialog row={row} onClose={() => setOpen(null)} onDone={onCancelled} />}
    </>
  );
}

/** O recibo com termos é só da loja dona deles; nas outras, a venda importada usa o recibo próprio na página da venda. */
function CustomerOrDetails({ source, title, onClose, onDetails }: { source: ReceiptSource; title: string; onClose: () => void; onDetails: () => void }) {
  const { store } = useStore();
  if (storeHasReceiptTerms(store.document)) return <CustomerReceiptDialog source={source} title={title} onClose={onClose} />;
  return <Dialog open onOpenChange={(v) => !v && onClose()}><DialogContent><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>Use o “Recibo da loja” na página desta venda.</DialogDescription></DialogHeader><DialogFooter><Button onClick={onDetails}>Abrir a venda</Button></DialogFooter></DialogContent></Dialog>;
}

function CancelDialog({ row, onClose, onDone }: { row: Row; onClose: () => void; onDone?: (() => void) | undefined }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const gestao = row.kind === "gestao";
  async function run() {
    if (!reason.trim()) { toast.error("Informe o motivo do cancelamento."); return; }
    setBusy(true);
    const { error } = gestao ? await supabase.rpc("cancel_sale", { _sale_id: row.id, _reason: reason }) : await supabase.rpc("historical_sale_cancel", { _id: row.id, _reason: reason });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    toast.success("Venda cancelada. Os itens voltaram ao estoque.");
    onClose();
    onDone?.();
    void qc.invalidateQueries();
  }
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Cancelar a venda {row.code}</DialogTitle><DialogDescription>{row.client}</DialogDescription></DialogHeader>
        <ul className="list-disc space-y-1 pl-4 text-sm">
          <li>Os itens voltam ao estoque e a venda sai do faturamento e do lucro.</li>
          {gestao ? <li>O reembolso ao cliente não é automático: registre na página da venda.</li> : <li><strong>O Mercado Phone não muda.</strong> Se a venda também foi desfeita lá, cancele lá.</li>}
        </ul>
        <div className="space-y-1.5"><Label htmlFor="motivo-cancelar">Motivo</Label><Textarea id="motivo-cancelar" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></div>
        <DialogFooter><Button variant="outline" disabled={busy} onClick={onClose}>Voltar</Button><Button variant="destructive" disabled={busy} onClick={() => void run()}>{busy ? "Cancelando…" : "Cancelar a venda"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FilesDialog({ row, canWrite, onClose }: { row: Row; canWrite: boolean; onClose: () => void }) {
  const { store } = useStore();
  const qc = useQueryClient();
  const folder = folderOf(store.id, row.id);
  const key = ["sale-files", store.id, row.id];
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const files = useQuery({ queryKey: key, queryFn: async () => { const { data, error } = await supabase.storage.from("store-files").list(folder, { limit: 100, sortBy: { column: "name", order: "desc" } }); if (error) throw error; return data ?? []; } });
  async function upload(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true);
    try {
      for (const f of Array.from(list)) {
        if (!FILE_TYPES.includes(f.type) || f.size > FILE_MAX) throw new Error("Envie PDF, XML ou foto de até 10 MB.");
        const { error } = await supabase.storage.from("store-files").upload(`${folder}/${Date.now()}-${safeFileName(f.name)}`, f, { contentType: f.type });
        if (error) throw new Error("Não foi possível enviar o arquivo.");
      }
      toast.success("Arquivo salvo na venda.");
    } catch (e) { toast.error(msg(e, "Não foi possível enviar o arquivo.")); } finally { setBusy(false); void qc.invalidateQueries({ queryKey: key }); }
  }
  async function view(name: string) {
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    const { data, error } = await supabase.storage.from("store-files").createSignedUrl(`${folder}/${name}`, 60);
    if (error || !tab) { tab?.close(); toast.error("Não foi possível abrir o arquivo."); return; }
    tab.location.href = data.signedUrl;
  }
  async function remove(name: string) {
    setBusy(true);
    const { data, error } = await supabase.storage.from("store-files").remove([`${folder}/${name}`]);
    setBusy(false); setRemoving(null);
    if (error || !data?.length) toast.error("Não foi possível excluir o arquivo."); else toast.success("Arquivo excluído.");
    void qc.invalidateQueries({ queryKey: key });
  }
  const pick = (label: string, icon: React.ReactNode, camera: boolean) => (
    <Button asChild variant="outline" size="sm"><label className="cursor-pointer">{icon}{label}<input type="file" className="sr-only" disabled={busy} multiple={!camera} accept={camera ? "image/*" : FILE_TYPES.join(",")} {...(camera ? { capture: "environment" as const } : {})} onChange={(e) => { void upload(e.target.files); e.target.value = ""; }} /></label></Button>
  );
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>Arquivos da venda {row.code}</DialogTitle><DialogDescription>{row.client}</DialogDescription></DialogHeader>
        {files.isLoading ? <p className="text-sm">Carregando…</p> : files.error ? <p role="alert" className="text-sm text-destructive">Não foi possível carregar os arquivos.</p> : !files.data?.length ? <p className="text-sm text-muted-foreground">Não há arquivos para esta venda.</p> : (
          <ul className="divide-y text-sm">{files.data.map((f) => (
            <li key={f.name} className="flex items-center gap-2 py-2">
              <button type="button" className="min-w-0 flex-1 truncate text-left underline-offset-2 hover:underline" onClick={() => void view(f.name)}>{shownFileName(f.name)}</button>
              {canWrite && (removing === f.name
                ? <><Button size="sm" variant="destructive" disabled={busy} onClick={() => void remove(f.name)}>Excluir</Button><Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>Não</Button></>
                : <Button size="icon" variant="ghost" aria-label={`Excluir ${shownFileName(f.name)}`} onClick={() => setRemoving(f.name)}><Trash2 className="h-4 w-4" /></Button>)}
            </li>))}</ul>)}
        {canWrite && <div className="flex flex-wrap gap-2">{pick("Enviar arquivos", <Upload className="mr-1 h-4 w-4" />, false)}{pick("Tirar foto", <Camera className="mr-1 h-4 w-4" />, true)}</div>}
      </DialogContent>
    </Dialog>
  );
}

function SignDialog({ row, onClose }: { row: Row; onClose: () => void }) {
  const { store } = useStore();
  const qc = useQueryClient();
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [signed, setSigned] = useState(false);
  const [busy, setBusy] = useState(false);
  const at = (e: PointerEvent<HTMLCanvasElement>) => { const r = e.currentTarget.getBoundingClientRect(); return [((e.clientX - r.left) * 1000) / r.width, ((e.clientY - r.top) * 360) / r.height] as const; };
  function down(e: PointerEvent<HTMLCanvasElement>) {
    const c = e.currentTarget.getContext("2d"); if (!c) return;
    e.currentTarget.setPointerCapture(e.pointerId); drawing.current = true;
    c.lineWidth = 6; c.lineCap = "round"; c.lineJoin = "round"; c.strokeStyle = "#000"; c.beginPath(); c.moveTo(...at(e));
  }
  function move(e: PointerEvent<HTMLCanvasElement>) { if (!drawing.current) return; const c = e.currentTarget.getContext("2d"); c?.lineTo(...at(e)); c?.stroke(); setSigned(true); }
  function clear() { canvas.current?.getContext("2d")?.clearRect(0, 0, 1000, 360); setSigned(false); }
  async function save() {
    setBusy(true);
    try {
      const blob = await new Promise<Blob | null>((r) => (canvas.current ? canvas.current.toBlob(r, "image/png") : r(null)));
      if (!blob) throw new Error();
      const { error } = await supabase.storage.from("store-files").upload(`${folderOf(store.id, row.id)}/${Date.now()}-${SIGNATURE}`, blob, { contentType: "image/png" });
      if (error) throw error;
      toast.success("Assinatura salva. Ela sai no recibo 80mm e fica em Arquivos.");
      void qc.invalidateQueries({ queryKey: ["sale-files", store.id, row.id] });
      onClose();
    } catch { toast.error("Não foi possível salvar a assinatura."); } finally { setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-2xl" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader><DialogTitle>Assinatura do cliente</DialogTitle><DialogDescription>Venda {row.code} · {row.client}. Assine com o dedo ou o mouse.</DialogDescription></DialogHeader>
        <canvas ref={canvas} width={1000} height={360} aria-label="Área de assinatura" className="w-full touch-none rounded-md border bg-white" onPointerDown={down} onPointerMove={move} onPointerUp={() => { drawing.current = false; }} onPointerCancel={() => { drawing.current = false; }} />
        <DialogFooter><Button variant="outline" disabled={busy} onClick={clear}>Limpar</Button><Button disabled={!signed || busy} onClick={() => void save()}>{busy ? "Salvando…" : "Salvar assinatura"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Itens "Nota fiscal" do menu da lista: usa o módulo de NFC-e que já existe; nunca emite nada sem a revisão da página da venda. */
function InvoiceItems({ row, onFiles }: { row: Row; onFiles: () => void }) {
  const { store, perms } = useStore();
  const navigate = useNavigate();
  const docsFn = useServerFn(fiscalSaleDocuments);
  const fileFn = useServerFn(fiscalFileUrl);
  const gestao = row.kind === "gestao";
  const docs = useQuery({ queryKey: ["fiscal-sale", store.id, row.id], enabled: gestao, queryFn: () => docsFn({ data: { storeId: store.id, saleId: row.id } }) });
  const all: FiscalDocRow[] = docs.data?.documents ?? [];
  const doc = all.find((d) => d.status === "autorizada") ?? all[0];
  const ok = doc?.status === "autorizada";
  const section = () => void navigate({ to: "/app/vendas/$id", params: { id: row.id }, hash: "nf-title" });
  async function file(kind: "danfe" | "xml") {
    if (!doc) return;
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    try { const r = await fileFn({ data: { storeId: store.id, documentId: doc.id, kind, download: kind === "xml" } }); if (tab) tab.location.href = r.url; } catch (e) { tab?.close(); toast.error(msg(e, "Não foi possível abrir a nota.")); }
  }
  return (
    <>
      {gestao ? <>
        <DropdownMenuItem disabled={ok || row.status !== "concluida" || !perms.registerSales} onSelect={section}><Upload />Emitir NFC-e</DropdownMenuItem>
        <DropdownMenuItem onSelect={section}><FileText />Conferir NFC-e</DropdownMenuItem>
        <DropdownMenuItem disabled={!ok || !doc?.danfe_path} onSelect={() => void file("danfe")}><Printer />Exibir PDF</DropdownMenuItem>
        <DropdownMenuItem disabled={!ok} onSelect={section}><MessageCircle />Enviar NF por WhatsApp</DropdownMenuItem>
        <DropdownMenuItem disabled={!ok} onSelect={section}><Mail />Enviar NF por e-mail</DropdownMenuItem>
        <DropdownMenuItem disabled={!ok || !doc?.xml_path} onSelect={() => void file("xml")}><FileText />XML</DropdownMenuItem>
        <DropdownMenuItem disabled={!ok || !perms.cancelSales} className="text-destructive" onSelect={section}><Ban />Cancelar NFC-e</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled><Upload />Emitir NF-e (ainda não disponível)</DropdownMenuItem>
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{docs.isLoading ? "Consultando…" : docs.error ? "Não foi possível consultar" : doc ? FISCAL_STATUS_LABEL[doc.status] : "Não emitida"}</DropdownMenuLabel>
      </> : <>
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Venda feita no Mercado Phone: emita a nota por lá, para não sair em dobro.</DropdownMenuLabel>
        <DropdownMenuItem asChild><a href="https://app.mercadophone.tech/index.php?class=TabVendaHeaderLists&method=onShow" target="_blank" rel="noopener noreferrer"><Upload />Emitir no Mercado Phone</a></DropdownMenuItem>
        <DropdownMenuItem onSelect={onFiles}><FolderOpen />Guardar ou ver a nota (PDF/XML)</DropdownMenuItem>
      </>}
    </>
  );
}

/** Menu "NFs" da página da venda. */
export function SaleInvoiceMenu({ row }: { row: Row }) {
  const { perms } = useStore();
  const [files, setFiles] = useState(false);
  if (row.kind === "mercado_phone_cancelada" || !(perms.registerSales || perms.viewContracts)) return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="outline" size="sm" aria-label={`Notas fiscais da venda ${row.code}`}><Settings className="mr-1 h-4 w-4" />NFs<ChevronDown className="ml-1 h-3 w-3" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64"><InvoiceItems row={row} onFiles={() => setFiles(true)} /></DropdownMenuContent>
      </DropdownMenu>
      {files && <FilesDialog row={row} canWrite={(perms.registerSales || perms.manageTeam) && row.status === "concluida"} onClose={() => setFiles(false)} />}
    </>
  );
}
