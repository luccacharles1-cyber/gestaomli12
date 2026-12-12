import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Download, Eye, Loader2 } from "lucide-react";
import {
  AUDIENCE_LABEL, COMPANY_FIELDS, KIND_LABEL, METHOD_LABEL, PRIVACY_KIND_LABEL, PRIVACY_STATUS_LABEL,
  downloadText, fillTokens, publishProblems, toCsv,
  type AcceptMethod, type AcceptanceKind, type Audience, type CompanySettings, type LegalDocument, type LegalVersion,
  type PrivacyKind, type PrivacyStatus,
} from "@/lib/legal";
import { fetchCompany, fetchVersion, isMissingSchema, legalDb } from "@/lib/legal-client";
import { formatDate, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { LegalText } from "./LegalText";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/**
 * Administração da plataforma → Jurídico e LGPD. Toda gravação passa por funções `admin_*` do banco, que
 * exigem `require_platform_admin()` e registram em `admin_audit`. Versões publicadas e aceites não mudam.
 */
export function AdminLegal() {
  const missing = useQuery({
    queryKey: ["admin-legal-ready"],
    queryFn: async () => {
      const r = await legalDb.from("legal_documents").select("id").limit(1);
      return r.error && isMissingSchema(r.error) ? "missing" : "ok";
    },
  });
  if (missing.data === "missing")
    return <p className="rounded-lg border p-4 text-sm text-muted-foreground">A migração 0051 (Central Jurídica e LGPD) ainda não foi aplicada neste banco.</p>;
  return (
    <Tabs defaultValue="documentos">
      <TabsList className="flex h-auto flex-wrap">
        <TabsTrigger value="documentos">Documentos</TabsTrigger>
        <TabsTrigger value="aceites">Aceites</TabsTrigger>
        <TabsTrigger value="solicitacoes">Solicitações LGPD</TabsTrigger>
        <TabsTrigger value="consentimentos">Consentimentos</TabsTrigger>
        <TabsTrigger value="empresa">Dados da empresa</TabsTrigger>
      </TabsList>
      <TabsContent value="documentos" className="mt-4"><Documents /></TabsContent>
      <TabsContent value="aceites" className="mt-4"><Acceptances /></TabsContent>
      <TabsContent value="solicitacoes" className="mt-4"><PrivacyRequests /></TabsContent>
      <TabsContent value="consentimentos" className="mt-4"><ConsentPurposes /></TabsContent>
      <TabsContent value="empresa" className="mt-4"><Company /></TabsContent>
    </Tabs>
  );
}

type VersionRow = Omit<LegalVersion, "content">;

function useLegalAdminData() {
  return useQuery({
    queryKey: ["admin-legal"],
    queryFn: async () => {
      const [d, v] = await Promise.all([
        legalDb.from("legal_documents").select("*").order("sort_order"),
        legalDb.from("legal_document_versions")
          .select("id, document_id, version_number, status, title, change_summary, requires_reacceptance, content_sha256, review_note, created_at, updated_at, published_at")
          .order("version_number", { ascending: false }),
      ]);
      if (d.error) throw d.error;
      if (v.error) throw v.error;
      return { docs: d.data as LegalDocument[], versions: v.data as VersionRow[] };
    },
  });
}

function rpcError(r: { error: { message: string } | null }): boolean {
  if (r.error) { toast.error(r.error.message); return true; }
  return false;
}

// ---------------------------------------------------------------- Documentos

function Documents() {
  const { data, isLoading, error } = useLegalAdminData();
  const { data: company } = useQuery({ queryKey: ["legal-company"], queryFn: fetchCompany });
  const [selected, setSelected] = useState<string | null>(null);
  if (error) return <p className="text-destructive">{(error as Error).message}</p>;
  if (isLoading || !data) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  const doc = data.docs.find((d) => d.id === selected) ?? null;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Os textos iniciais são minutas e só podem ser publicados depois da revisão jurídica: a publicação é recusada enquanto houver
        trechos <strong>[PENDENTE]</strong> ou dados da empresa em branco. Uma versão publicada nunca é alterada; mudanças viram uma nova versão.
      </p>
      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted-foreground"><tr><th className="p-3 font-medium">Documento</th><th className="p-3 font-medium">Exigência</th><th className="p-3 font-medium">Vigente</th><th className="p-3 font-medium">Rascunho</th></tr></thead>
          <tbody className="divide-y">
            {data.docs.map((d) => {
              const cur = data.versions.find((v) => v.id === d.current_version_id);
              const draft = data.versions.find((v) => v.document_id === d.id && v.status === "rascunho");
              return (
                <tr key={d.id} className={cn("cursor-pointer hover:bg-muted/40", selected === d.id && "bg-muted/60")} onClick={() => setSelected(selected === d.id ? null : d.id)}>
                  <td className="p-3 font-medium">{d.title}</td>
                  <td className="p-3">{KIND_LABEL[d.acceptance_kind]}{d.acceptance_kind !== "nenhum" && <span className="block text-xs text-muted-foreground">{AUDIENCE_LABEL[d.audience]}</span>}</td>
                  <td className="p-3">{cur ? `v${cur.version_number} · ${formatDate(cur.published_at)}` : <span className="text-muted-foreground">Não publicado</span>}</td>
                  <td className="p-3">{draft ? <Badge variant="secondary">v{draft.version_number}</Badge> : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {doc && <DocumentPanel key={doc.id} doc={doc} versions={data.versions.filter((v) => v.document_id === doc.id)} company={company ?? null} />}
    </div>
  );
}

function DocumentPanel({ doc, versions, company }: { doc: LegalDocument; versions: VersionRow[]; company: CompanySettings | null }) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-legal"] });
  const draftRow = versions.find((v) => v.status === "rascunho") ?? null;
  const published = versions.filter((v) => v.status === "publicado");
  const [viewing, setViewing] = useState<VersionRow | null>(null);
  const [reaccept, setReaccept] = useState(false);

  return (
    <div className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{doc.title}</h2>
        <a href={`/juridico/${doc.slug}`} target="_blank" rel="noopener noreferrer" className="text-sm underline-offset-4 hover:underline">/juridico/{doc.slug}</a>
      </div>
      <DocumentSettings doc={doc} onSaved={refresh} />
      <DraftEditor doc={doc} draftRow={draftRow} currentVersionId={doc.current_version_id} company={company} onChanged={refresh} />
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Versões publicadas</h3>
          {doc.current_version_id && doc.acceptance_kind !== "nenhum" && <Button size="sm" variant="outline" onClick={() => setReaccept(true)}>Solicitar novo aceite</Button>}
        </div>
        {doc.reaccept_after && <p className="mt-1 text-xs text-muted-foreground">Novo aceite solicitado em {formatDateTime(doc.reaccept_after)}: aceites anteriores a essa data deixaram de valer.</p>}
        {published.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">Nenhuma versão publicada.</p> : (
          <ul className="mt-2 divide-y rounded-lg border">
            {published.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-2 p-3 text-sm">
                <span className="font-medium">v{v.version_number}</span>
                {v.id === doc.current_version_id && <Badge>Vigente</Badge>}
                {!v.requires_reacceptance && <Badge variant="secondary">Ajuste menor</Badge>}
                <span className="text-muted-foreground">{formatDateTime(v.published_at)}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{v.change_summary}</span>
                <Button size="sm" variant="ghost" onClick={() => setViewing(v)}><Eye className="mr-1 h-4 w-4" />Ver</Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <VersionViewer row={viewing} onClose={() => setViewing(null)} />
      <ReacceptDialog doc={reaccept ? doc : null} onClose={() => setReaccept(false)} onDone={refresh} />
    </div>
  );
}

function DocumentSettings({ doc, onSaved }: { doc: LegalDocument; onSaved: () => void }) {
  const [kind, setKind] = useState<AcceptanceKind>(doc.acceptance_kind);
  const [audience, setAudience] = useState<Audience>(doc.audience);
  const [summary, setSummary] = useState(doc.summary ?? "");
  const [busy, setBusy] = useState(false);
  const dirty = kind !== doc.acceptance_kind || audience !== doc.audience || summary !== (doc.summary ?? "");

  async function save() {
    if (doc.current_version_id && kind !== doc.acceptance_kind && kind !== "nenhum"
      && !window.confirm("Este documento já está publicado. Passar a exigir aceite fará todos os usuários afetados confirmarem antes de continuar. Salvar?")) return;
    setBusy(true);
    const r = await legalDb.rpc("admin_legal_set_document", { _document_id: doc.id, _acceptance_kind: kind, _audience: audience, _summary: summary });
    setBusy(false);
    if (rpcError(r)) return;
    toast.success("Configuração salva.");
    onSaved();
  }

  return (
    <div className="grid gap-3 rounded-lg border p-3 sm:grid-cols-3">
      <div className="space-y-1.5">
        <Label>Exigência</Label>
        <Select value={kind} onValueChange={(v) => setKind(v as AcceptanceKind)}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>{(Object.keys(KIND_LABEL) as AcceptanceKind[]).map((k) => <SelectItem key={k} value={k}>{KIND_LABEL[k]}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label>Quem confirma</Label>
        <Select value={audience} onValueChange={(v) => setAudience(v as Audience)} disabled={kind === "nenhum"}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>{(Object.keys(AUDIENCE_LABEL) as Audience[]).map((k) => <SelectItem key={k} value={k}>{AUDIENCE_LABEL[k]}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="ld-summary">Resumo (lista pública)</Label>
        <Input id="ld-summary" value={summary} maxLength={300} onChange={(e) => setSummary(e.target.value)} />
      </div>
      <div className="sm:col-span-3"><Button size="sm" variant="outline" disabled={!dirty || busy} onClick={() => void save()}>{busy ? "Salvando…" : "Salvar configuração"}</Button></div>
    </div>
  );
}

function DraftEditor({ doc, draftRow, currentVersionId, company, onChanged }: {
  doc: LegalDocument; draftRow: VersionRow | null; currentVersionId: string | null; company: CompanySettings | null; onChanged: () => void;
}) {
  const { data: draft, isLoading, refetch } = useQuery({
    queryKey: ["admin-legal-version", draftRow?.id, draftRow?.updated_at],
    queryFn: () => fetchVersion(draftRow!.id),
    enabled: !!draftRow,
  });
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [summary, setSummary] = useState("");
  const [relevant, setRelevant] = useState(true);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);

  useEffect(() => {
    if (!draft) return;
    setTitle(draft.title); setContent(draft.content); setSummary(draft.change_summary ?? ""); setRelevant(draft.requires_reacceptance);
  }, [draft]);

  const dirty = !!draft && (title !== draft.title || content !== draft.content || summary !== (draft.change_summary ?? "") || relevant !== draft.requires_reacceptance);
  const problems = useMemo(() => publishProblems(content, company), [content, company]);

  async function newDraft() {
    setBusy(true);
    const cur = currentVersionId ? await fetchVersion(currentVersionId).catch(() => null) : null;
    const r = await legalDb.rpc("admin_legal_save_draft", {
      _document_id: doc.id, _version_id: null, _title: cur?.title ?? doc.title, _content: cur?.content ?? "",
      _change_summary: null, _requires_reacceptance: true,
    });
    setBusy(false);
    if (rpcError(r)) return;
    onChanged();
  }

  async function save() {
    if (!draft) return;
    setBusy(true);
    const r = await legalDb.rpc("admin_legal_save_draft", {
      _document_id: doc.id, _version_id: draft.id, _title: title, _content: content, _change_summary: summary, _requires_reacceptance: relevant,
    });
    setBusy(false);
    if (rpcError(r)) return;
    toast.success("Rascunho salvo.");
    onChanged();
    void refetch();
  }

  async function discard() {
    if (!draft || !window.confirm("Descartar este rascunho? As versões publicadas não são afetadas.")) return;
    setBusy(true);
    const r = await legalDb.rpc("admin_legal_delete_draft", { _version_id: draft.id });
    setBusy(false);
    if (rpcError(r)) return;
    toast.success("Rascunho descartado.");
    onChanged();
  }

  if (!draftRow)
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed p-3">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">Sem rascunho. Para mudar o texto, crie uma nova versão (começa com o texto vigente).</p>
        <Button size="sm" disabled={busy} onClick={() => void newDraft()}>Nova versão</Button>
      </div>
    );
  if (isLoading || !draft) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;

  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">Rascunho — versão {draft.version_number}</h3>
        <span className="text-xs text-muted-foreground">salvo em {formatDateTime(draft.updated_at)}</span>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => setPreview((p) => !p)}>{preview ? "Editar" : "Pré-visualizar"}</Button>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5"><Label htmlFor="dr-title">Título</Label><Input id="dr-title" value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} /></div>
        <div className="space-y-1.5"><Label htmlFor="dr-sum">O que mudou nesta versão</Label><Input id="dr-sum" value={summary} maxLength={300} onChange={(e) => setSummary(e.target.value)} /></div>
      </div>
      {preview ? (
        <div className="max-h-[60vh] overflow-y-auto rounded-md border bg-background p-4"><LegalText content={fillTokens(content, company)} /></div>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor="dr-content">Texto</Label>
          <Textarea id="dr-content" className="min-h-[22rem] font-mono text-xs" value={content} onChange={(e) => setContent(e.target.value)} />
          <p className="text-xs text-muted-foreground">
            Formatação: <code># Título</code>, <code>## Seção</code>, <code>- item</code>, <code>1. item</code>, <code>**negrito**</code>. Marcadores preenchidos com os dados da empresa na publicação:{" "}
            <code>{"{{razao_social}} {{nome_comercial}} {{cnpj}} {{endereco}} {{email_juridico}} {{email_privacidade}} {{encarregado_nome}} {{telefone_contato}} {{foro}} {{data_vigencia}}"}</code>
          </p>
        </div>
      )}
      <div className="flex items-start gap-3 rounded-md bg-muted/40 p-3">
        <Switch id="dr-rel" checked={relevant} onCheckedChange={setRelevant} />
        <label htmlFor="dr-rel" className="text-sm">
          <span className="font-medium">Mudança relevante: exige novo aceite</span>
          <span className="block text-muted-foreground">Desligado = ajuste menor (correção de texto); quem aceitou a versão anterior continua em dia.</span>
        </label>
      </div>
      {problems.length > 0 && (
        <div className="rounded-md border border-gold/50 bg-gold-soft p-3 text-sm">
          <p className="flex items-center gap-1.5 font-medium"><AlertTriangle className="h-4 w-4" aria-hidden="true" />Ainda não pode ser publicado</p>
          <ul className="mt-1 list-disc pl-5">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!dirty || busy} onClick={() => void save()}>{busy ? "Salvando…" : "Salvar rascunho"}</Button>
        <Button size="sm" variant="outline" disabled={dirty || busy || problems.length > 0} onClick={() => setPublishing(true)}>Publicar versão {draft.version_number}</Button>
        <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => void discard()}>Descartar rascunho</Button>
        {dirty && <span className="self-center text-xs text-muted-foreground">Salve antes de publicar.</span>}
      </div>
      <PublishDialog open={publishing} draft={draft} doc={doc} onClose={() => setPublishing(false)} onDone={onChanged} />
    </div>
  );
}

function PublishDialog({ open, draft, doc, onClose, onDone }: { open: boolean; draft: LegalVersion; doc: LegalDocument; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setNote(""); setConfirm(false); } }, [open]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await legalDb.rpc("admin_legal_publish", { _version_id: draft.id, _review_note: note });
    setBusy(false);
    if (rpcError(r)) return;
    toast.success(`Versão ${draft.version_number} publicada.`);
    onClose();
    onDone();
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Publicar {doc.title} — versão {draft.version_number}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <p className="text-sm text-muted-foreground">
            A publicação é definitiva: o texto fica imutável, com hash SHA-256, e passa a valer na Central Jurídica.
            {doc.acceptance_kind !== "nenhum" && draft.requires_reacceptance && " Os usuários afetados terão de aceitar esta versão antes de continuar."}
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="pub-note">Revisão jurídica (quem revisou e quando)</Label>
            <Textarea id="pub-note" rows={2} value={note} maxLength={500} placeholder="Ex.: Revisado e aprovado por Dr(a). Nome, OAB/UF 00000, em 12/12/2026." onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="flex items-start gap-2.5">
            <Checkbox id="pub-ok" className="mt-0.5" checked={confirm} onCheckedChange={(v) => setConfirm(v === true)} />
            <label htmlFor="pub-ok" className="text-sm">Confirmo que este texto foi revisado e aprovado juridicamente e autorizo a publicação.</label>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
            <Button disabled={!confirm || note.trim().length < 10 || busy}>{busy ? "Publicando…" : "Publicar"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function VersionViewer({ row, onClose }: { row: VersionRow | null; onClose: () => void }) {
  const { data, isLoading } = useQuery({ queryKey: ["admin-legal-version", row?.id], queryFn: () => fetchVersion(row!.id), enabled: !!row });
  return (
    <Dialog open={!!row} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader><DialogTitle>{row?.title} — versão {row?.version_number}</DialogTitle></DialogHeader>
        {row && (
          <div className="space-y-1 rounded-md bg-muted/40 p-3 text-xs">
            <p>Publicada em {formatDateTime(row.published_at)} · {row.requires_reacceptance ? "exigiu novo aceite" : "ajuste menor"}</p>
            {row.review_note && <p>Revisão: {row.review_note}</p>}
            {row.content_sha256 && <p className="break-all font-mono">SHA-256 {row.content_sha256}</p>}
          </div>
        )}
        {isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : data && <LegalText content={data.content} />}
      </DialogContent>
    </Dialog>
  );
}

function ReacceptDialog({ doc, onClose, onDone }: { doc: LegalDocument | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (doc) setReason(""); }, [doc]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!doc) return;
    setBusy(true);
    const r = await legalDb.rpc("admin_legal_request_reacceptance", { _document_id: doc.id, _reason: reason });
    setBusy(false);
    if (rpcError(r)) return;
    toast.success("Novo aceite solicitado.");
    onClose();
    onDone();
  }
  return (
    <Dialog open={!!doc} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Solicitar novo aceite — {doc?.title}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <p className="text-sm text-muted-foreground">Todos os usuários afetados terão de confirmar a versão vigente de novo antes de continuar. Os aceites anteriores continuam guardados no histórico.</p>
          <div className="space-y-1.5"><Label htmlFor="ra-reason">Motivo (fica na auditoria)</Label><Textarea id="ra-reason" rows={2} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
            <Button disabled={reason.trim().length < 5 || busy}>{busy ? "Salvando…" : "Solicitar"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Aceites

type StatusRow = { user_id: string; email: string; store_id: string | null; store_name: string | null; status: "em_dia" | "pendente" | "nao_exigido"; version_number: number | null; accepted_at: string | null; method: AcceptMethod | null };
const STATUS_LABEL = { em_dia: "Em dia", pendente: "Pendente", nao_exigido: "Não exigido" } as const;

function Acceptances() {
  const { data } = useLegalAdminData();
  const docs = (data?.docs ?? []).filter((d) => d.current_version_id && d.acceptance_kind !== "nenhum");
  const [docId, setDocId] = useState<string>("");
  const [filter, setFilter] = useState<"todos" | "em_dia" | "pendente">("todos");
  const [exporting, setExporting] = useState(false);
  const doc = docs.find((d) => d.id === docId) ?? docs[0] ?? null;

  const status = useQuery({
    queryKey: ["admin-legal-status", doc?.id],
    enabled: !!doc,
    queryFn: async () => {
      const r = await legalDb.rpc("admin_legal_status", { _document_id: doc!.id });
      if (r.error) throw r.error;
      return r.data as StatusRow[];
    },
  });
  const rows = (status.data ?? []).filter((r) => filter === "todos" || r.status === filter);
  const counts = { em_dia: 0, pendente: 0 };
  for (const r of status.data ?? []) if (r.status !== "nao_exigido") counts[r.status]++;

  function exportStatus() {
    if (!doc) return;
    downloadText(`situacao-${doc.slug}-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(
      ["E-mail", "Usuário", "Loja", "Situação", "Versão aceita", "Aceito em", "Forma"],
      rows.map((r) => [r.email, r.user_id, r.store_name, STATUS_LABEL[r.status], r.version_number, r.accepted_at ? formatDateTime(r.accepted_at) : "", r.method ? METHOD_LABEL[r.method] : ""]),
    ));
  }

  async function exportRecords() {
    setExporting(true);
    try {
      const all: Record<string, unknown>[] = [];
      for (let from = 0; ; from += 1000) {
        const r = await legalDb.from("legal_acceptances")
          .select("id, accepted_at, declared_at, user_id, user_email, store_id, store_name, document_slug, document_title, version_number, kind, method, ip, user_agent, content_sha256")
          .order("accepted_at").range(from, from + 999);
        if (r.error) throw r.error;
        all.push(...r.data);
        if (r.data.length < 1000) break;
      }
      const cols = ["id", "accepted_at", "declared_at", "user_id", "user_email", "store_id", "store_name", "document_slug", "document_title", "version_number", "kind", "method", "ip", "user_agent", "content_sha256"];
      downloadText(`registros-de-aceite-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(cols, all.map((a) => cols.map((c) => a[c]))));
    } catch (e) { toast.error((e as Error).message); } finally { setExporting(false); }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label>Documento</Label>
          <Select value={doc?.id ?? ""} onValueChange={setDocId} disabled={!docs.length}>
            <SelectTrigger className="w-72"><SelectValue placeholder="Nenhum documento publicado" /></SelectTrigger>
            <SelectContent>{docs.map((d) => <SelectItem key={d.id} value={d.id}>{d.title}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label>Situação</Label>
          <Select value={filter} onValueChange={(v) => setFilter(v as typeof filter)}>
            <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="todos">Todas</SelectItem><SelectItem value="em_dia">Em dia</SelectItem><SelectItem value="pendente">Pendentes</SelectItem></SelectContent>
          </Select>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={!rows.length} onClick={exportStatus}><Download className="mr-1 h-4 w-4" />Situação (CSV)</Button>
          <Button size="sm" variant="outline" disabled={exporting} onClick={() => void exportRecords()}><Download className="mr-1 h-4 w-4" />{exporting ? "Exportando…" : "Todos os registros de aceite (CSV)"}</Button>
        </div>
      </div>
      {!doc ? <p className="text-sm text-muted-foreground">Nenhum documento publicado exige aceite ainda.</p> : (
        <>
          <p className="text-sm">{counts.em_dia} em dia · {counts.pendente} pendente(s)</p>
          {status.isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : status.error ? <p className="text-destructive">{(status.error as Error).message}</p> : (
            <div className="overflow-x-auto rounded-xl border bg-card">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground"><tr><th className="p-3 font-medium">Usuário</th><th className="p-3 font-medium">Loja</th><th className="p-3 font-medium">Situação</th><th className="p-3 font-medium">Último aceite</th></tr></thead>
                <tbody className="divide-y">
                  {rows.map((r) => (
                    <tr key={`${r.user_id}:${r.store_id ?? ""}`}>
                      <td className="p-3 break-all">{r.email}</td>
                      <td className="p-3">{r.store_name ?? "—"}</td>
                      <td className="p-3"><Badge variant={r.status === "em_dia" ? "default" : r.status === "pendente" ? "destructive" : "secondary"}>{STATUS_LABEL[r.status]}</Badge></td>
                      <td className="p-3">{r.accepted_at ? `v${r.version_number} · ${formatDateTime(r.accepted_at)} · ${r.method ? METHOD_LABEL[r.method] : ""}` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Solicitações LGPD

type RequestRow = { id: string; user_id: string; user_email: string | null; store_name: string | null; kind: PrivacyKind; details: string | null; status: PrivacyStatus; response: string | null; created_at: string; due_at: string; handled_at: string | null };

function PrivacyRequests() {
  const [onlyOpen, setOnlyOpen] = useState(true);
  const [editing, setEditing] = useState<RequestRow | null>(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-privacy-requests"],
    queryFn: async () => {
      const r = await legalDb.from("privacy_requests").select("*").order("created_at", { ascending: false }).limit(500);
      if (r.error) throw r.error;
      return r.data as RequestRow[];
    },
  });
  const rows = (data ?? []).filter((q) => !onlyOpen || q.status === "aberta" || q.status === "em_analise");
  const now = Date.now();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2"><Switch id="pr-open" checked={onlyOpen} onCheckedChange={setOnlyOpen} /><Label htmlFor="pr-open">Só em andamento</Label></div>
        <p className="text-xs text-muted-foreground">Prazo de referência: 15 dias (art. 19, II, LGPD), a confirmar pelo jurídico. A execução de exclusões e correções é feita pela equipe técnica; aqui fica o registro da decisão e da resposta ao titular.</p>
      </div>
      {error ? <p className="text-destructive">{(error as Error).message}</p> : isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : !rows.length ? (
        <p className="text-sm text-muted-foreground">Nenhuma solicitação {onlyOpen ? "em andamento" : "registrada"}.</p>
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {rows.map((q) => {
            const late = (q.status === "aberta" || q.status === "em_analise") && Date.parse(q.due_at) < now;
            return (
              <li key={q.id} className="space-y-1 p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{PRIVACY_KIND_LABEL[q.kind]}</span>
                  <Badge variant={q.status === "concluida" ? "default" : q.status === "recusada" ? "destructive" : "secondary"}>{PRIVACY_STATUS_LABEL[q.status]}</Badge>
                  {late && <Badge variant="destructive">Prazo vencido</Badge>}
                  <span className="text-xs text-muted-foreground">{q.user_email}{q.store_name ? ` · ${q.store_name}` : ""} · {formatDateTime(q.created_at)} · prazo {formatDate(q.due_at)}</span>
                  <Button size="sm" variant="outline" className="ml-auto" onClick={() => setEditing(q)}>Responder</Button>
                </div>
                {q.details && <p className="whitespace-pre-wrap text-muted-foreground">{q.details}</p>}
                {q.response && <p className="whitespace-pre-wrap"><span className="font-medium">Resposta: </span>{q.response}</p>}
              </li>
            );
          })}
        </ul>
      )}
      <RequestDialog row={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function RequestDialog({ row, onClose }: { row: RequestRow | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<PrivacyStatus>("em_analise");
  const [response, setResponse] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (row) { setStatus(row.status === "aberta" ? "em_analise" : row.status); setResponse(row.response ?? ""); } }, [row]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!row) return;
    setBusy(true);
    const r = await legalDb.rpc("admin_privacy_request_update", { _id: row.id, _status: status, _response: response });
    setBusy(false);
    if (rpcError(r)) return;
    toast.success("Solicitação atualizada.");
    await qc.invalidateQueries({ queryKey: ["admin-privacy-requests"] });
    onClose();
  }
  return (
    <Dialog open={!!row} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{row ? PRIVACY_KIND_LABEL[row.kind] : ""}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <p className="text-sm text-muted-foreground break-all">{row?.user_email}</p>
          <div className="space-y-1.5">
            <Label>Situação</Label>
            <Select value={status} onValueChange={(v) => setStatus(v as PrivacyStatus)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(PRIVACY_STATUS_LABEL) as PrivacyStatus[]).map((k) => <SelectItem key={k} value={k}>{PRIVACY_STATUS_LABEL[k]}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rq-resp">Resposta ao titular {status === "concluida" || status === "recusada" ? "(obrigatória)" : ""}</Label>
            <Textarea id="rq-resp" rows={4} maxLength={4000} value={response} onChange={(e) => setResponse(e.target.value)} />
            <p className="text-xs text-muted-foreground">O titular vê esta resposta na Central de Privacidade. Em recusas, informe o motivo (por exemplo, obrigação legal de guarda).</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
            <Button disabled={busy}>{busy ? "Salvando…" : "Salvar"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Consentimentos

type PurposeRow = { id: string; code: string; title: string; description: string; active: boolean };

function ConsentPurposes() {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<PurposeRow | "new" | null>(null);
  const { data, isLoading } = useQuery({
    queryKey: ["admin-consent-purposes"],
    queryFn: async () => {
      const r = await legalDb.from("legal_consent_purposes").select("*").order("created_at");
      if (r.error) throw r.error;
      return r.data as PurposeRow[];
    },
  });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          Finalidades opcionais (ex.: novidades por e-mail). Só cadastre o que o sistema realmente faz. Hoje não há nenhuma: o sistema não usa cookies ou dados para publicidade ou análise.
          O texto de uma finalidade com consentimentos registrados não muda — crie outra.
        </p>
        <Button size="sm" onClick={() => setEditing("new")}>Nova finalidade</Button>
      </div>
      {isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : !data?.length ? <p className="text-sm text-muted-foreground">Nenhuma finalidade cadastrada.</p> : (
        <ul className="divide-y rounded-xl border bg-card">
          {data.map((p) => (
            <li key={p.id} className="flex flex-wrap items-start gap-2 p-3 text-sm">
              <div className="min-w-0 flex-1"><p className="font-medium">{p.title} <span className="font-mono text-xs text-muted-foreground">{p.code}</span></p><p className="text-muted-foreground">{p.description}</p></div>
              <Badge variant={p.active ? "default" : "secondary"}>{p.active ? "Ativa" : "Inativa"}</Badge>
              <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>Editar</Button>
            </li>
          ))}
        </ul>
      )}
      <PurposeDialog row={editing} onClose={() => setEditing(null)} onDone={() => qc.invalidateQueries({ queryKey: ["admin-consent-purposes"] })} />
    </div>
  );
}

function PurposeDialog({ row, onClose, onDone }: { row: PurposeRow | "new" | null; onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!row) return;
    const r = row === "new" ? null : row;
    setCode(r?.code ?? ""); setTitle(r?.title ?? ""); setDescription(r?.description ?? ""); setActive(r?.active ?? false);
  }, [row]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await legalDb.rpc("admin_consent_purpose_save", { _id: row === "new" ? null : row?.id, _code: code, _title: title, _description: description, _active: active });
    setBusy(false);
    if (rpcError(r)) return;
    toast.success("Finalidade salva.");
    onDone();
    onClose();
  }
  return (
    <Dialog open={!!row} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{row === "new" ? "Nova finalidade" : "Editar finalidade"}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="cp-code">Código</Label><Input id="cp-code" value={code} disabled={row !== "new"} pattern="[a-z0-9_]{3,40}" placeholder="novidades_email" onChange={(e) => setCode(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="cp-title">Título</Label><Input id="cp-title" value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="cp-desc">Descrição mostrada ao usuário</Label><Textarea id="cp-desc" rows={3} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} /></div>
          <div className="flex items-center gap-2"><Switch id="cp-active" checked={active} onCheckedChange={setActive} /><Label htmlFor="cp-active">Ativa (aparece no cadastro e na Central de Privacidade)</Label></div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
            <Button disabled={busy}>{busy ? "Salvando…" : "Salvar"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Empresa

function Company() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["legal-company"], queryFn: fetchCompany });
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data) setForm(Object.fromEntries(COMPANY_FIELDS.map((f) => [f.key, data[f.key] ?? ""])));
  }, [data]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await legalDb.rpc("admin_legal_save_company", { _data: form });
    setBusy(false);
    if (rpcError(r)) return;
    toast.success("Dados da empresa salvos.");
    await qc.invalidateQueries({ queryKey: ["legal-company"] });
  }
  if (isLoading) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  return (
    <form onSubmit={submit} className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
      <p className="text-sm text-muted-foreground">
        Dados da empresa responsável pela plataforma. Preenchem os marcadores dos documentos na publicação e aparecem na Central Jurídica.
        Versões já publicadas não mudam: para atualizar um documento com novos dados, publique uma nova versão.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {COMPANY_FIELDS.map((f) => (
          <div key={f.key} className={cn("space-y-1.5", f.key === "endereco" && "sm:col-span-2")}>
            <Label htmlFor={`co-${f.key}`}>{f.label}</Label>
            <Input id={`co-${f.key}`} value={form[f.key] ?? ""} maxLength={300} placeholder={f.hint}
              type={f.key.startsWith("email") ? "email" : "text"} onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))} />
          </div>
        ))}
      </div>
      <Button disabled={busy}>{busy ? "Salvando…" : "Salvar"}</Button>
    </form>
  );
}
