import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Download, ExternalLink, Loader2 } from "lucide-react";
import { useStore } from "@/lib/store-context";
import {
  KIND_LABEL, METHOD_LABEL, PRIVACY_KIND_LABEL, PRIVACY_STATUS_LABEL, downloadText,
  type AcceptMethod, type PrivacyKind, type PrivacyStatus,
} from "@/lib/legal";
import { fetchCompany, fetchDocuments, isMissingSchema, legalDb } from "@/lib/legal-client";
import { legalSetConsent } from "@/lib/legal.functions";
import { formatDate, formatDateTime } from "@/lib/format";
import { PageHeader } from "@/components/app/PageHeader";
import { LegalText } from "@/components/legal/LegalText";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export const Route = createFileRoute("/_authenticated/app/privacidade")({
  head: () => ({ meta: [{ title: "Central de Privacidade — MLI Gestão" }, { name: "description", content: "Documentos, aceites, consentimentos e solicitações sobre seus dados pessoais." }, { name: "robots", content: "noindex" }] }),
  component: Privacidade,
});

type Acceptance = {
  id: string; document_title: string; document_slug: string; version_number: number; kind: "aceite" | "ciencia";
  method: AcceptMethod; store_name: string | null; accepted_at: string; ip: string | null; content_sha256: string;
};
type Purpose = { id: string; title: string; description: string };
type ConsentEvent = { purpose_id: string; granted: boolean; created_at: string };
type Request = { id: string; kind: PrivacyKind; status: PrivacyStatus; details: string | null; response: string | null; created_at: string; due_at: string; store_name: string | null };

function Section({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border bg-card p-4 sm:p-6">
      <h2 className="text-base font-semibold">{title}</h2>
      {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Privacidade() {
  const { userId } = useStore();
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Central de Privacidade" subtitle="Seus documentos, aceites, consentimentos e pedidos sobre dados pessoais (LGPD)." />
      <Documents />
      <MyAcceptances userId={userId} />
      <Consents userId={userId} />
      <Requests userId={userId} />
      <Contact />
    </div>
  );
}

function Documents() {
  const { data, isLoading } = useQuery({ queryKey: ["legal-docs-public"], queryFn: async () => (await fetchDocuments()).filter((d) => d.current_version_id) });
  return (
    <Section title="Documentos vigentes" subtitle="Termos e políticas da plataforma. As versões anteriores que você aceitou ficam em “Meus aceites”.">
      {isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : !data?.length ? (
        <p className="text-sm text-muted-foreground">Os documentos estão em elaboração e revisão jurídica e ainda não foram publicados.</p>
      ) : (
        <ul className="divide-y">
          {data.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-2 py-2.5">
              <span className="min-w-0 flex-1 text-sm font-medium">{d.title}</span>
              {d.acceptance_kind !== "nenhum" && <Badge variant="secondary">{KIND_LABEL[d.acceptance_kind]}</Badge>}
              <a href={`/juridico/${d.slug}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm underline-offset-4 hover:underline">Ler<ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /></a>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 text-xs text-muted-foreground">
        Cookies e armazenamento no navegador: o sistema usa apenas o necessário para funcionar (sessão de login, loja selecionada e tema claro/escuro). Não usamos cookies de publicidade nem de análise de comportamento.
      </p>
    </Section>
  );
}

function MyAcceptances({ userId }: { userId: string }) {
  const [snapshot, setSnapshot] = useState<{ title: string; content: string } | null>(null);
  const { data, isLoading } = useQuery({
    queryKey: ["legal-my-acceptances", userId],
    queryFn: async () => {
      // Filtra pelo próprio usuário: o administrador da plataforma lê todos pela RLS.
      const r = await legalDb.from("legal_acceptances")
        .select("id, document_title, document_slug, version_number, kind, method, store_name, accepted_at, ip, content_sha256")
        .eq("user_id", userId).order("accepted_at", { ascending: false });
      if (r.error && isMissingSchema(r.error)) return [];
      if (r.error) throw r.error;
      return r.data as Acceptance[];
    },
  });

  async function openSnapshot(a: Acceptance) {
    const r = await legalDb.from("legal_acceptances").select("content_snapshot").eq("id", a.id).maybeSingle();
    if (r.error || !r.data) { toast.error("Não foi possível abrir o texto aceito."); return; }
    setSnapshot({ title: `${a.document_title} — versão ${a.version_number}`, content: r.data.content_snapshot });
  }

  return (
    <Section title="Meus aceites" subtitle="Histórico permanente: cada registro guarda a cópia exata do texto aceito e não pode ser alterado.">
      {isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : !data?.length ? (
        <p className="text-sm text-muted-foreground">Nenhum aceite registrado ainda.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr><th className="py-2 pr-3 font-medium">Documento</th><th className="py-2 pr-3 font-medium">Tipo</th><th className="py-2 pr-3 font-medium">Quando</th><th className="py-2 pr-3 font-medium">Forma</th><th className="py-2 font-medium" /></tr>
            </thead>
            <tbody className="divide-y">
              {data.map((a) => (
                <tr key={a.id}>
                  <td className="py-2 pr-3">{a.document_title} <span className="text-muted-foreground">v{a.version_number}</span>{a.store_name && <span className="block text-xs text-muted-foreground">Loja {a.store_name}</span>}</td>
                  <td className="py-2 pr-3">{a.kind === "ciencia" ? "Ciência" : "Aceite"}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">{formatDateTime(a.accepted_at)}{a.ip && <span className="block text-xs text-muted-foreground">IP {a.ip}</span>}</td>
                  <td className="py-2 pr-3">{METHOD_LABEL[a.method]}</td>
                  <td className="py-2 text-right"><Button size="sm" variant="ghost" onClick={() => void openSnapshot(a)}>Ver texto</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Dialog open={!!snapshot} onOpenChange={(o) => { if (!o) setSnapshot(null); }}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader><DialogTitle>{snapshot?.title}</DialogTitle></DialogHeader>
          {snapshot && <LegalText content={snapshot.content} />}
        </DialogContent>
      </Dialog>
    </Section>
  );
}

function Consents({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const setConsent = useServerFn(legalSetConsent);
  const [busy, setBusy] = useState<string | null>(null);
  const { data, isLoading } = useQuery({
    queryKey: ["legal-consents", userId],
    queryFn: async () => {
      const p = await legalDb.from("legal_consent_purposes").select("id, title, description").eq("active", true).order("created_at");
      if (p.error && isMissingSchema(p.error)) return { purposes: [], state: {} as Record<string, boolean> };
      if (p.error) throw p.error;
      const e = await legalDb.from("legal_consent_events").select("purpose_id, granted, created_at").eq("user_id", userId).order("created_at");
      if (e.error) throw e.error;
      const state: Record<string, boolean> = {};
      for (const ev of e.data as ConsentEvent[]) state[ev.purpose_id] = ev.granted;
      return { purposes: p.data as Purpose[], state };
    },
  });

  async function toggle(id: string, granted: boolean) {
    setBusy(id);
    try {
      await setConsent({ data: { purposeId: id, granted } });
      toast.success(granted ? "Consentimento registrado." : "Consentimento revogado.");
      await qc.invalidateQueries({ queryKey: ["legal-consents", userId] });
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  }

  return (
    <Section title="Consentimentos opcionais" subtitle="Usos que dependem da sua autorização. Você pode conceder ou revogar quando quiser, sem afetar o uso do sistema.">
      {isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : !data?.purposes.length ? (
        <p className="text-sm text-muted-foreground">No momento a plataforma não usa seus dados para nenhuma finalidade opcional.</p>
      ) : (
        <ul className="space-y-3">
          {data.purposes.map((p) => (
            <li key={p.id} className="flex items-start gap-3 rounded-lg border p-3">
              <div className="min-w-0 flex-1"><p className="text-sm font-medium">{p.title}</p><p className="text-sm text-muted-foreground">{p.description}</p></div>
              <Switch checked={!!data.state[p.id]} disabled={busy === p.id} onCheckedChange={(v) => void toggle(p.id, v)} aria-label={p.title} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

const REQUEST_HELP: Record<PrivacyKind, string> = {
  acesso: "Confirmação e cópia dos dados pessoais da sua conta. Você também pode baixar agora o resumo da conta no botão ao lado.",
  correcao: "Diga qual dado está incorreto e qual é o correto.",
  exportacao: "Cópia dos seus dados em formato estruturado para levar a outro serviço.",
  exclusao: "Exclusão da sua conta e dos dados pessoais. Registros que a lei manda guardar (por exemplo, aceites, dados fiscais e de vendas da loja) são mantidos pelo prazo legal, e os dados de clientes da loja pertencem à loja.",
  contato: "Qualquer dúvida ou pedido sobre seus dados pessoais, enviado ao encarregado (DPO).",
};

function Requests({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const { store } = useStore();
  const [kind, setKind] = useState<PrivacyKind>("acesso");
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const { data, isLoading } = useQuery({
    queryKey: ["privacy-requests", userId],
    queryFn: async () => {
      const r = await legalDb.from("privacy_requests").select("id, kind, status, details, response, created_at, due_at, store_name")
        .eq("user_id", userId).order("created_at", { ascending: false });
      if (r.error && isMissingSchema(r.error)) return [];
      if (r.error) throw r.error;
      return r.data as Request[];
    },
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (kind === "exclusao" && !window.confirm("Enviar o pedido de exclusão da conta? Ele será analisado e você receberá a resposta registrada aqui.")) return;
    setBusy(true);
    const r = await legalDb.rpc("privacy_request_create", { _kind: kind, _details: details.trim() || null, _store_id: store.id });
    setBusy(false);
    if (r.error) { toast.error(r.error.message); return; }
    toast.success("Solicitação registrada.");
    setDetails("");
    await qc.invalidateQueries({ queryKey: ["privacy-requests", userId] });
  }

  async function exportMine() {
    setExporting(true);
    const r = await legalDb.rpc("privacy_my_data");
    setExporting(false);
    if (r.error) { toast.error(r.error.message); return; }
    downloadText(`meus-dados-mli-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(r.data, null, 2), "application/json;charset=utf-8");
  }

  return (
    <Section title="Meus dados e solicitações" subtitle="Direitos do titular (art. 18 da LGPD): acesso, correção, portabilidade, exclusão e contato com o encarregado.">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 p-3">
        <p className="min-w-0 flex-1 text-sm">Resumo da sua conta (perfil, lojas e permissões, aceites, consentimentos e pedidos), em JSON.</p>
        <Button variant="outline" size="sm" disabled={exporting} onClick={() => void exportMine()}><Download className="mr-1 h-4 w-4" />{exporting ? "Gerando…" : "Baixar meus dados"}</Button>
      </div>
      <form onSubmit={submit} className="mt-4 space-y-3">
        <div className="grid gap-3 sm:grid-cols-[16rem_1fr]">
          <div className="space-y-1.5">
            <Label htmlFor="pr-kind">Tipo de pedido</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as PrivacyKind)}>
              <SelectTrigger id="pr-kind"><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(PRIVACY_KIND_LABEL) as PrivacyKind[]).map((k) => <SelectItem key={k} value={k}>{PRIVACY_KIND_LABEL[k]}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <p className="self-end text-sm text-muted-foreground">{REQUEST_HELP[kind]}</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pr-details">Detalhes {kind === "correcao" || kind === "contato" ? "(obrigatório)" : "(opcional)"}</Label>
          <Textarea id="pr-details" maxLength={4000} rows={3} value={details} onChange={(e) => setDetails(e.target.value)} />
        </div>
        <Button disabled={busy}>{busy ? "Enviando…" : "Enviar solicitação"}</Button>
      </form>
      {isLoading ? null : !!data?.length && (
        <ul className="mt-6 divide-y border-t">
          {data.map((q) => (
            <li key={q.id} className="py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{PRIVACY_KIND_LABEL[q.kind]}</span>
                <Badge variant={q.status === "concluida" ? "default" : q.status === "recusada" ? "destructive" : "secondary"}>{PRIVACY_STATUS_LABEL[q.status]}</Badge>
                <span className="text-xs text-muted-foreground">aberta em {formatDateTime(q.created_at)}{q.status === "aberta" || q.status === "em_analise" ? ` · prazo de referência ${formatDate(q.due_at)}` : ""}</span>
              </div>
              {q.details && <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{q.details}</p>}
              {q.response && <p className="mt-2 whitespace-pre-wrap rounded-md bg-muted/50 p-2"><span className="font-medium">Resposta: </span>{q.response}</p>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function Contact() {
  const { data } = useQuery({ queryKey: ["legal-company"], queryFn: fetchCompany });
  return (
    <Section title="Contato sobre privacidade (LGPD)">
      {data?.email_privacidade ? (
        <p className="text-sm">
          Encarregado pelo tratamento de dados{data.encarregado_nome ? `: ${data.encarregado_nome}` : ""} ·{" "}
          <a className="underline" href={`mailto:${data.email_privacidade}`}>{data.email_privacidade}</a>
          {data.razao_social && <span className="block text-muted-foreground">Controladora: {data.razao_social}</span>}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">O canal do encarregado ainda está sendo definido. Enquanto isso, use “Falar com o encarregado (LGPD)” acima: o pedido fica registrado e é respondido aqui.</p>
      )}
    </Section>
  );
}
