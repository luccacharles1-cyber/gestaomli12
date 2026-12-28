import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
  AlertTriangle,
  Ban,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  Mail,
  RefreshCw,
  Send,
} from "lucide-react";
import { useStore } from "@/lib/store-context";
import {
  fiscalCancel,
  fiscalEmit,
  fiscalFileUrl,
  fiscalOverview,
  fiscalRefresh,
  fiscalReview,
  fiscalSaleDocuments,
  fiscalSend,
  type FiscalDocRow,
} from "@/lib/fiscal.functions";
import {
  CANCEL_STATUS_LABEL,
  DELIVERY_STATUS_LABEL,
  ENVIRONMENT_LABEL,
  FISCAL_STATUS_LABEL,
  type Pendency,
} from "@/lib/fiscal";
import { formatBRL } from "@/lib/money";
import { formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const errMsg = (e: unknown) =>
  e instanceof Error ? e.message : "Não foi possível concluir agora. Tente de novo.";
const statusVariant = (s: FiscalDocRow["status"]) =>
  s === "autorizada"
    ? "default"
    : s === "rejeitada" || s === "denegada"
      ? "destructive"
      : ("secondary" as const);
const EVENT_LABEL: Record<string, string> = {
  emissao_solicitada: "Emissão solicitada",
  emissao: "Resposta da emissão",
  consulta: "Consulta de situação",
  webhook: "Aviso do provedor",
  cancelamento_solicitado: "Cancelamento solicitado",
  cancelamento: "Resposta do cancelamento",
  envio_whatsapp: "Envio por WhatsApp",
  envio_email: "Envio por e-mail",
  arquivo_xml: "XML autorizado guardado",
  arquivo_danfe: "DANFE guardado",
};

export function PendencyList({ items }: { items: Pendency[] }) {
  if (!items.length) return null;
  return (
    <ul className="space-y-1 text-sm">
      {items.map((p) => (
        <li key={p.code} className={p.blocking ? "text-destructive" : "text-muted-foreground"}>
          <AlertTriangle className="mr-1 inline h-3.5 w-3.5" />
          {p.message}
          {!p.blocking && " (aviso)"}
        </li>
      ))}
    </ul>
  );
}

export function FiscalSection({ saleId, saleStatus }: { saleId: string; saleStatus: string }) {
  const { store, perms, member } = useStore();
  const qc = useQueryClient();
  const canView = perms.registerSales || perms.viewContracts;
  const getDocs = useServerFn(fiscalSaleDocuments);
  const getOverview = useServerFn(fiscalOverview);
  const refreshFn = useServerFn(fiscalRefresh);
  const fileUrl = useServerFn(fiscalFileUrl);
  const docsQ = useQuery({
    queryKey: ["fiscal-sale", store.id, saleId],
    enabled: canView,
    queryFn: () => getDocs({ data: { storeId: store.id, saleId } }),
  });
  const ovQ = useQuery({
    queryKey: ["fiscal-overview", store.id],
    enabled: canView,
    queryFn: () => getOverview({ data: { storeId: store.id } }),
  });
  const [reviewOpen, setReviewOpen] = useState(false);
  const [sendDoc, setSendDoc] = useState<{
    doc: FiscalDocRow;
    channel: "whatsapp" | "email";
  } | null>(null);
  const [cancelDoc, setCancelDoc] = useState<FiscalDocRow | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  if (!canView) return null;

  const docs = docsQ.data?.documents ?? [];
  const current =
    docs.find((d) =>
      [
        "em_validacao",
        "processando",
        "aguardando_consulta",
        "autorizada",
        "cancelada",
        "denegada",
      ].includes(d.status),
    ) ??
    docs[0] ??
    null;
  const active =
    current &&
    ["em_validacao", "processando", "aguardando_consulta", "autorizada"].includes(current.status)
      ? current
      : null;
  const reload = () => qc.invalidateQueries({ queryKey: ["fiscal-sale", store.id, saleId] });

  async function refresh(doc: FiscalDocRow) {
    setBusy("consulta");
    try {
      const r = await refreshFn({ data: { storeId: store.id, documentId: doc.id } });
      toast.message(`Situação: ${FISCAL_STATUS_LABEL[r.status]}`);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(null);
      void reload();
    }
  }
  async function openFile(doc: FiscalDocRow, kind: "xml" | "danfe", download: boolean) {
    try {
      const r = await fileUrl({ data: { storeId: store.id, documentId: doc.id, kind, download } });
      window.open(r.url, "_blank", "noopener");
    } catch (e) {
      toast.error(errMsg(e));
    }
  }

  const deliveries = docsQ.data?.deliveries ?? [];
  const events = docsQ.data?.events ?? [];
  const blockingConfig = (ovQ.data?.pendencies ?? []).filter((p) => p.blocking);

  return (
    <section
      className="space-y-3 rounded-xl border bg-card p-4 text-sm print:hidden"
      aria-labelledby="nf-title"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="nf-title" className="text-lg font-semibold">
          Nota fiscal (NFC-e)
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={current ? statusVariant(current.status) : "outline"}>
            {current ? FISCAL_STATUS_LABEL[current.status] : FISCAL_STATUS_LABEL.nao_emitida}
          </Badge>
          {current?.environment === "homologacao" && (
            <Badge variant="outline">Homologação — sem valor fiscal</Badge>
          )}
          {current?.cancel_status && current.cancel_status !== "concluido" && (
            <Badge variant="outline">{CANCEL_STATUS_LABEL[current.cancel_status]}</Badge>
          )}
        </div>
      </div>

      {docsQ.error ? (
        <p role="alert" className="text-destructive">
          Não foi possível carregar a nota fiscal.
        </p>
      ) : docsQ.isLoading ? (
        <p>Carregando…</p>
      ) : (
        <>
          {current && (
            <div className="space-y-1">
              {current.numero != null && (
                <p>
                  NFC-e nº {current.numero} · série {current.serie ?? "—"} ·{" "}
                  {formatBRL(current.total)}
                </p>
              )}
              {current.chave && (
                <p className="break-all text-xs text-muted-foreground">
                  Chave de acesso: {current.chave}
                </p>
              )}
              {current.authorized_at && (
                <p className="text-xs text-muted-foreground">
                  Autorizada em {formatDateTime(current.authorized_at)} · protocolo{" "}
                  {current.protocolo ?? "—"}
                </p>
              )}
              {current.consumer_doc_masked && (
                <p className="text-xs text-muted-foreground">
                  Consumidor: {current.consumer_name ?? "—"} · {current.consumer_doc_masked}
                </p>
              )}
              {current.status_message && current.status !== "autorizada" && (
                <p
                  className={
                    current.status === "rejeitada" || current.status === "denegada"
                      ? "text-destructive"
                      : "text-muted-foreground"
                  }
                >
                  {current.status_code ? `${current.status_code} — ` : ""}
                  {current.status_message}
                </p>
              )}
              {current.cancel_status === "rejeitado" && current.cancel_message && (
                <p className="text-destructive">Cancelamento: {current.cancel_message}</p>
              )}
            </div>
          )}

          {!active && saleStatus === "concluida" && blockingConfig.length > 0 && (
            <div className="space-y-1 rounded-md border border-dashed p-3">
              <p className="font-medium">Emissão bloqueada até completar a configuração:</p>
              <PendencyList items={blockingConfig} />
              {member.role === "owner" ? (
                <a href="/app/configuracoes?aba=fiscal" className="text-primary underline">
                  Abrir Configurações &gt; Fiscal
                </a>
              ) : (
                <p className="text-muted-foreground">
                  Só o proprietário da loja completa essa configuração.
                </p>
              )}
            </div>
          )}
          {saleStatus !== "concluida" && !active && (
            <p className="text-muted-foreground">Venda cancelada: não há emissão de NFC-e.</p>
          )}
          {saleStatus !== "concluida" && current?.status === "autorizada" && (
            <p className="text-muted-foreground">
              A venda foi cancelada, mas a NFC-e continua autorizada. O cancelamento da nota é
              separado e segue as regras e o prazo da Sefaz.
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            {perms.registerSales &&
              saleStatus === "concluida" &&
              (!active || active.status !== "autorizada") && (
                <Button onClick={() => setReviewOpen(true)} disabled={!!busy}>
                  <FileText className="mr-1 h-4 w-4" />
                  {active ? "Emitir NFC-e (retomar)" : "Emitir NFC-e"}
                </Button>
              )}
            {perms.registerSales &&
              current &&
              ["processando", "aguardando_consulta", "em_validacao", "autorizada"].includes(
                current.status,
              ) && (
                <Button variant="outline" disabled={!!busy} onClick={() => void refresh(current)}>
                  {busy === "consulta" ? (
                    <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-1 h-4 w-4" />
                  )}
                  Consultar situação
                </Button>
              )}
            {current?.status === "autorizada" && (
              <>
                <Button
                  variant="outline"
                  disabled={!current.danfe_path}
                  onClick={() => void openFile(current, "danfe", false)}
                >
                  <ExternalLink className="mr-1 h-4 w-4" />
                  Ver DANFE
                </Button>
                <Button
                  variant="outline"
                  disabled={!current.danfe_path}
                  onClick={() => void openFile(current, "danfe", true)}
                >
                  <Download className="mr-1 h-4 w-4" />
                  Baixar PDF
                </Button>
                <Button
                  variant="outline"
                  disabled={!current.xml_path}
                  onClick={() => void openFile(current, "xml", true)}
                >
                  <Download className="mr-1 h-4 w-4" />
                  Baixar XML
                </Button>
                {perms.registerSales && (
                  <>
                    <Button
                      variant="outline"
                      disabled={!ovQ.data?.channels.whatsapp}
                      title={
                        ovQ.data?.channels.whatsapp
                          ? undefined
                          : "WhatsApp não conectado nesta loja"
                      }
                      onClick={() => setSendDoc({ doc: current, channel: "whatsapp" })}
                    >
                      <Send className="mr-1 h-4 w-4" />
                      Enviar por WhatsApp
                    </Button>
                    <Button
                      variant="outline"
                      disabled
                      title="Envio por e-mail pendente: nenhum serviço de e-mail configurado"
                    >
                      <Mail className="mr-1 h-4 w-4" />
                      Enviar por e-mail
                    </Button>
                  </>
                )}
                {perms.cancelSales && current.cancel_status !== "processando" && (
                  <Button variant="destructive" onClick={() => setCancelDoc(current)}>
                    <Ban className="mr-1 h-4 w-4" />
                    Cancelar NFC-e
                  </Button>
                )}
              </>
            )}
          </div>
          {current?.status === "autorizada" && !ovQ.data?.channels.email && (
            <p className="text-xs text-muted-foreground">
              Envio por e-mail: pendente de configuração (nenhum serviço de e-mail integrado).
            </p>
          )}
          {current?.status === "autorizada" && (!current.danfe_path || !current.xml_path) && (
            <p className="text-xs text-muted-foreground">
              DANFE/XML ainda não recebidos do provedor. Use “Consultar situação”.
            </p>
          )}

          {(events.length > 0 || deliveries.length > 0) && (
            <details className="border-t pt-2">
              <summary className="cursor-pointer font-medium">Histórico fiscal e de envios</summary>
              {deliveries.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {deliveries.map((d) => (
                    <li key={d.id} className="flex flex-wrap justify-between gap-2">
                      <span>
                        {d.channel === "whatsapp" ? "WhatsApp" : "E-mail"} para {d.recipient_masked}
                        {d.automatic ? " (automático)" : ""}:{" "}
                        <strong>{DELIVERY_STATUS_LABEL[d.status]}</strong>
                        {d.error ? ` — ${d.error}` : ""}
                      </span>
                      <span className="text-muted-foreground">{formatDateTime(d.updated_at)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <ul className="mt-2 space-y-1">
                {events.map((e) => (
                  <li key={e.id} className="flex flex-wrap justify-between gap-2">
                    <span>
                      {EVENT_LABEL[e.kind] ?? e.kind}
                      {e.status_code ? ` · ${e.status_code}` : ""}
                      {e.message ? ` — ${e.message}` : ""}
                      {!e.applied ? " (ignorado: fora de ordem)" : ""}
                    </span>
                    <span className="text-muted-foreground">{formatDateTime(e.created_at)}</span>
                  </li>
                ))}
              </ul>
              {docs.length > 1 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Tentativas anteriores:{" "}
                  {docs
                    .slice(1)
                    .map((d) => FISCAL_STATUS_LABEL[d.status])
                    .join(", ")}
                </p>
              )}
            </details>
          )}
        </>
      )}

      {reviewOpen && (
        <ReviewDialog
          saleId={saleId}
          onClose={() => setReviewOpen(false)}
          onDone={reload}
          whatsappReady={!!ovQ.data?.channels.whatsapp}
        />
      )}
      {sendDoc && (
        <SendDialog
          doc={sendDoc.doc}
          channel={sendDoc.channel}
          saleId={saleId}
          onClose={() => setSendDoc(null)}
          onDone={reload}
        />
      )}
      {cancelDoc && (
        <CancelDialog doc={cancelDoc} onClose={() => setCancelDoc(null)} onDone={reload} />
      )}
    </section>
  );
}

function ReviewDialog({
  saleId,
  onClose,
  onDone,
  whatsappReady,
}: {
  saleId: string;
  onClose: () => void;
  onDone: () => void;
  whatsappReady: boolean;
}) {
  const { store } = useStore();
  const review = useServerFn(fiscalReview);
  const emit = useServerFn(fiscalEmit);
  const [identify, setIdentify] = useState(false);
  const [finalOk, setFinalOk] = useState(false);
  const [sendWa, setSendWa] = useState(false);
  const [busy, setBusy] = useState(false);
  const token = useRef(crypto.randomUUID()); // um token por revisão: clique duplo devolve a mesma nota
  const q = useQuery({
    queryKey: ["fiscal-review", store.id, saleId, identify, finalOk],
    queryFn: () =>
      review({
        data: {
          storeId: store.id,
          saleId,
          options: { identifyConsumer: identify, consumerFinalConfirmed: finalOk },
        },
      }),
  });
  const r = q.data;
  const blocking = (r?.pendencies ?? []).filter((p) => p.blocking);
  const s = r?.snapshot;
  const consumerIsCnpj = r?.client?.documentMasked?.includes("/") ?? false;

  async function submit() {
    setBusy(true);
    try {
      const res = await emit({
        data: {
          storeId: store.id,
          saleId,
          clientToken: token.current,
          options: { identifyConsumer: identify, consumerFinalConfirmed: finalOk },
          sendWhatsapp: sendWa,
        },
      });
      if (res.status === "autorizada") toast.success("NFC-e autorizada.");
      else if (res.status === "rejeitada" || res.status === "denegada")
        toast.error(
          `NFC-e ${FISCAL_STATUS_LABEL[res.status].toLowerCase()}. Veja o motivo na venda.`,
        );
      else
        toast.message(
          `NFC-e: ${FISCAL_STATUS_LABEL[res.status]}. Consulte a situação em instantes.`,
        );
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
      onDone();
    }
  }

  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Revisar NFC-e antes de emitir</DialogTitle>
        </DialogHeader>
        {q.isLoading ? (
          <p>Montando a nota a partir da venda…</p>
        ) : q.error ? (
          <p role="alert" className="text-destructive">
            {errMsg(q.error)}
          </p>
        ) : (
          <div className="space-y-4 text-sm">
            {r?.environment === "homologacao" && (
              <p className="rounded-md bg-muted p-2 font-medium">
                Ambiente de HOMOLOGAÇÃO: nota de teste, sem valor fiscal.
              </p>
            )}
            {s && (
              <>
                <section>
                  <p className="font-semibold">Emitente</p>
                  <p>
                    {s.emitter.legal_name} · CNPJ {s.emitter.cnpj} · IE {s.emitter.ie}
                  </p>
                  <p className="text-muted-foreground">
                    {s.emitter.street}, {s.emitter.street_number} — {s.emitter.district},{" "}
                    {s.emitter.city}/{s.emitter.uf}
                  </p>
                </section>
                <section className="space-y-1">
                  <p className="font-semibold">Consumidor</p>
                  {r?.client ? (
                    <p>
                      {r.client.name ?? "Sem nome"} ·{" "}
                      {r.client.documentMasked ?? "sem CPF/CNPJ no cadastro"}
                    </p>
                  ) : (
                    <p className="text-muted-foreground">
                      Venda sem cliente vinculado (consumidor não identificado).
                    </p>
                  )}
                  {r?.client?.hasDocument && (
                    <label className="flex items-center gap-2">
                      <Checkbox
                        checked={identify}
                        onCheckedChange={(v) => setIdentify(v === true)}
                      />
                      Identificar o consumidor na nota com o documento do cadastro
                    </label>
                  )}
                  {identify && consumerIsCnpj && (
                    <label className="flex items-center gap-2">
                      <Checkbox checked={finalOk} onCheckedChange={(v) => setFinalOk(v === true)} />
                      Confirmo que a empresa compra como consumidora final (uso próprio, não
                      revenda)
                    </label>
                  )}
                  {s.consumer && (
                    <p className="text-xs text-muted-foreground">Na nota: {s.consumer.document}</p>
                  )}
                </section>
                <section>
                  <p className="font-semibold">Itens</p>
                  <ul className="space-y-1">
                    {s.items.map((i) => (
                      <li key={i.n} className="border-b pb-1">
                        <p>
                          {i.n}. {i.description} — {i.quantity} × {formatBRL(i.unit_price)} ={" "}
                          {formatBRL(i.gross)}
                          {Number(i.discount) > 0 ? ` (desconto ${formatBRL(i.discount)})` : ""}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          NCM {i.ncm ?? "—"} · CFOP {i.cfop ?? "—"} ·{" "}
                          {i.cst_icms ? `CST/CSOSN ${i.cst_icms}` : "CST/CSOSN —"} · origem{" "}
                          {i.origem ?? "—"}
                          {i.additional_info ? ` · ${i.additional_info}` : ""}
                        </p>
                      </li>
                    ))}
                  </ul>
                </section>
                <section>
                  <p>
                    Itens: {formatBRL(s.totals.items)} · Descontos: {formatBRL(s.totals.discount)}
                  </p>
                  <p className="font-semibold">Total da nota: {formatBRL(s.totals.total)}</p>
                  <p className="mt-1 font-semibold">Pagamentos</p>
                  <ul>
                    {s.payments.map((p, i) => (
                      <li key={i}>
                        {p.label}: {formatBRL(p.amount)}
                        {p.installments && p.installments > 1 ? ` em ${p.installments}x` : ""}
                      </li>
                    ))}
                  </ul>
                </section>
              </>
            )}
            {(r?.pendencies.length ?? 0) > 0 && (
              <section>
                <p className="font-semibold">
                  {blocking.length ? "Pendências que impedem a emissão" : "Avisos"}
                </p>
                <PendencyList items={r!.pendencies} />
              </section>
            )}
            <section>
              <p className="font-semibold">Depois da autorização</p>
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={sendWa}
                  disabled={!whatsappReady || !r?.client?.whatsapp}
                  onCheckedChange={(v) => setSendWa(v === true)}
                />
                Enviar por WhatsApp{" "}
                {r?.client?.whatsapp
                  ? `para ${r.client.whatsapp}`
                  : "(cliente sem WhatsApp no cadastro)"}
                {!whatsappReady && " — WhatsApp não conectado"}
              </label>
              <p className="text-xs text-muted-foreground">
                E-mail: pendente de configuração (nenhum serviço de e-mail integrado).
              </p>
            </section>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Voltar
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={busy || q.isLoading || !!q.error || blocking.length > 0}
          >
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            Emitir NFC-e
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SendDialog({
  doc,
  channel,
  saleId,
  onClose,
  onDone,
}: {
  doc: FiscalDocRow;
  channel: "whatsapp" | "email";
  saleId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { store } = useStore();
  const send = useServerFn(fiscalSend);
  const review = useServerFn(fiscalReview);
  const q = useQuery({
    queryKey: ["fiscal-review-client", store.id, saleId],
    queryFn: () =>
      review({
        data: {
          storeId: store.id,
          saleId,
          options: { identifyConsumer: false, consumerFinalConfirmed: false },
        },
      }),
  });
  const [to, setTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const token = useRef(crypto.randomUUID());
  const value =
    to ?? (channel === "whatsapp" ? q.data?.client?.whatsapp : q.data?.client?.email) ?? "";
  async function submit() {
    setBusy(true);
    try {
      const r = await send({
        data: {
          storeId: store.id,
          documentId: doc.id,
          channel,
          recipient: value,
          clientToken: token.current,
        },
      });
      if (r.status === "falhou")
        toast.error(
          "O envio falhou. Veja o motivo no histórico; a nota continua válida e não foi reemitida.",
        );
      else
        toast.success(
          `Envio: ${DELIVERY_STATUS_LABEL[r.status as keyof typeof DELIVERY_STATUS_LABEL] ?? r.status}.`,
        );
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
      onDone();
    }
  }
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Enviar NFC-e por {channel === "whatsapp" ? "WhatsApp" : "e-mail"}
          </DialogTitle>
        </DialogHeader>
        {doc.environment === "homologacao" && (
          <p className="text-sm">
            Nota de homologação: só pode ir para os destinatários de teste cadastrados em
            Configurações &gt; Fiscal.
          </p>
        )}
        <Label htmlFor="nf-to">
          {channel === "whatsapp"
            ? "WhatsApp do destinatário (DDD + número)"
            : "E-mail do destinatário"}
        </Label>
        <Input
          id="nf-to"
          value={value}
          onChange={(e) => setTo(e.target.value)}
          inputMode={channel === "whatsapp" ? "tel" : "email"}
        />
        <p className="text-xs text-muted-foreground">
          O cliente recebe um link seguro (válido por 30 dias) para o DANFE. Fora da janela de 24 h
          do WhatsApp, o envio usa o modelo aprovado configurado.
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Voltar
          </Button>
          <Button onClick={() => void submit()} disabled={busy || value.trim().length < 5}>
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Enviar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CancelDialog({
  doc,
  onClose,
  onDone,
}: {
  doc: FiscalDocRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const { store } = useStore();
  const cancel = useServerFn(fiscalCancel);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const len = reason.trim().length;
  async function submit() {
    setBusy(true);
    try {
      const r = await cancel({
        data: { storeId: store.id, documentId: doc.id, reason: reason.trim() },
      });
      if (r.status === "cancelada") toast.success("NFC-e cancelada na Sefaz.");
      else if (r.cancelStatus === "rejeitado")
        toast.error("Cancelamento rejeitado. Veja o motivo na venda; a nota continua autorizada.");
      else toast.message("Cancelamento em processamento. Consulte a situação em instantes.");
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
      onDone();
    }
  }
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cancelar NFC-e nº {doc.numero ?? "—"}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          Cancela só o documento fiscal, dentro do prazo da Sefaz. A venda, o estoque e o financeiro
          não mudam — para desfazer a venda, use “Cancelar venda”.
        </p>
        <Label htmlFor="nf-reason">Justificativa (15 a 255 caracteres)</Label>
        <Textarea
          id="nf-reason"
          rows={3}
          maxLength={255}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">{len}/255</p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Voltar
          </Button>
          <Button
            variant="destructive"
            onClick={() => void submit()}
            disabled={busy || len < 15 || len > 255}
          >
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Confirmar cancelamento
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
