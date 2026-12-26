import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Lock, Plus, Search } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatBRL } from "@/lib/money";
import { formatDateTime, todayISO } from "@/lib/format";
import { ACTIVITY_LABEL, FIELD_LABEL, MODALITY_LABEL, digits, personErrors, type Modality, type Person } from "@/lib/mdm-dashboard";
import { ClientDocuments } from "./ClientFiles";
import { EnrollmentBadge, PersonFields, day, personFromProfile, rpc, type ProfilePerson } from "./shared";

type Row = { id: string; name: string; cpf_masked: string | null; whatsapp: string | null; created_at: string; phones_active: number; contracts: number; with_guarantor: number };
type P = ProfilePerson;
type Profile = {
  id: string; full: boolean; created_at: string; address_text: string | null; person: P;
  contracts: Array<{
    id: string; status: "ativo" | "encerrado"; modality: Modality; modality_note: string | null; delivered_on: string | null; reference: string | null;
    sale_id: string | null; notes: string | null; created_at: string; ended_at: string | null; end_reason: string | null;
    phone: { id: string; model: string; color: string | null; storage: string | null; serial_hint: string | null; imei_hint: string | null; status: "local" };
    guarantor: (P & { id: string; relation: string | null; anonymized: boolean }) | null;
  }>;
  history: Array<{ action: string; fields: string[]; note: string | null; created_at: string; actor: string }>;
};

export function useMdmClients(storeId: string) {
  return useQuery({ queryKey: ["mdm-clients", storeId], queryFn: () => rpc<Row[]>("mdm_clients_list", { _store_id: storeId }) });
}

export function ClientsTab({ storeId, canEdit, onNew, onOpenPhone }: { storeId: string; canEdit: boolean; onNew: () => void; onOpenPhone: (id: string) => void }) {
  const { data = [], isLoading, error } = useMdmClients(storeId);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const d = digits(q);
  // CPF: a lista só tem o CPF mascarado, então a busca por CPF é feita no servidor.
  const { data: docMatch = [] } = useQuery({
    queryKey: ["mdm-clients-doc", storeId, d],
    enabled: d.length >= 4,
    queryFn: () => rpc<string[]>("mdm_clients_match_doc", { _store_id: storeId, _digits: d }),
  });
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return data;
    return data.filter((c) => c.name.toLowerCase().includes(t) || (d.length >= 4 && (digits(c.whatsapp).includes(d) || docMatch.includes(c.id))));
  }, [data, q, d, docMatch]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por nome, CPF ou telefone" />
        </div>
        {canEdit && <Button onClick={onNew}><Plus className="h-4 w-4" />Cadastrar cliente</Button>}
      </div>
      {isLoading ? <p className="text-sm text-muted-foreground">Carregando…</p>
        : error ? <p className="text-sm text-destructive">{(error as Error).message}</p>
        : data.length === 0 ? (
          <div className="rounded-xl border bg-card p-6 text-center text-sm">
            <p className="font-semibold">Nenhum cliente com telefone no MDM ainda.</p>
            <p className="mt-1 text-muted-foreground">Cadastre o cliente, o fiador (se houver) e o iPhone em um só fluxo.</p>
            {canEdit && <Button className="mt-4" onClick={onNew}>Cadastrar cliente</Button>}
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto rounded-xl border bg-card md:block">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase text-muted-foreground"><tr className="border-b">
                  <th className="p-3">Nome</th><th className="p-3">CPF</th><th className="p-3">WhatsApp</th><th className="p-3">Telefones</th><th className="p-3">Com fiador</th><th className="p-3">Cadastro</th><th className="p-3" />
                </tr></thead>
                <tbody className="divide-y">
                  {list.map((c) => (
                    <tr key={c.id}>
                      <td className="p-3 font-medium">{c.name}</td><td className="p-3 tabular-nums">{c.cpf_masked ?? "—"}</td><td className="p-3">{c.whatsapp ?? "—"}</td>
                      <td className="p-3">{c.phones_active}{c.contracts > c.phones_active ? <span className="text-muted-foreground"> ({c.contracts - c.phones_active} encerr.)</span> : null}</td>
                      <td className="p-3">{c.with_guarantor}</td><td className="p-3">{day(c.created_at)}</td>
                      <td className="p-3 text-right"><Button size="sm" variant="outline" onClick={() => setOpen(c.id)}>Ver cadastro</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="space-y-2 md:hidden">
              {list.map((c) => (
                <li key={c.id} className="rounded-xl border bg-card p-3 text-sm">
                  <p className="font-medium">{c.name}</p>
                  <p className="text-muted-foreground">{c.cpf_masked ?? "Sem CPF"} · {c.whatsapp ?? "sem WhatsApp"}</p>
                  <p className="text-muted-foreground">{c.phones_active} telefone(s) · {c.with_guarantor} com fiador · desde {day(c.created_at)}</p>
                  <Button size="sm" variant="outline" className="mt-2 w-full" onClick={() => setOpen(c.id)}>Ver cadastro</Button>
                </li>
              ))}
            </ul>
            {list.length === 0 && <p className="text-sm text-muted-foreground">Nenhum cliente encontrado.</p>}
          </>
        )}
      {open && <ClientProfileDialog clientId={open} storeId={storeId} canEdit={canEdit} onClose={() => setOpen(null)} onOpenPhone={(id) => { setOpen(null); onOpenPhone(id); }} />}
    </div>
  );
}

export function ClientProfileDialog({ clientId, storeId, canEdit, onClose, onOpenPhone }: { clientId: string; storeId: string; canEdit: boolean; onClose: () => void; onOpenPhone: (id: string) => void }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["mdm-client", clientId], queryFn: () => rpc<Profile>("mdm_client_profile", { _client_id: clientId }) });
  const { data: sales = [] } = useQuery({
    queryKey: ["mdm-client-sales", clientId],
    queryFn: async () => (await supabase.from("sales").select("id, receipt_number, total, created_at, status").eq("client_id", clientId).order("created_at", { ascending: false }).limit(10)).data ?? [],
  });
  const [edit, setEdit] = useState<{ kind: "cliente" | "fiador"; id: string; form: Person } | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ["mdm-client", clientId] }), qc.invalidateQueries({ queryKey: ["mdm-clients", storeId] }), qc.invalidateQueries({ queryKey: ["mdm-registry", storeId] })]);

  async function saveEdit() {
    if (!edit) return;
    const errs = personErrors(edit.form, edit.kind, todayISO());
    if (errs.length) { toast.error(errs[0]); return; }
    setBusy(true);
    try {
      const f = edit.form;
      const data = { ...f, cpf: digits(f.cpf), whatsapp: digits(f.whatsapp), phone2: digits(f.phone2), cep: digits(f.cep) };
      await rpc(edit.kind === "cliente" ? "mdm_update_client" : "mdm_update_guarantor", edit.kind === "cliente" ? { _client_id: edit.id, _data: data } : { _guarantor_id: edit.id, _data: data });
      toast.success("Cadastro atualizado. A alteração ficou no histórico.");
      setEdit(null); await refresh();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  async function endContract(id: string) {
    const reason = window.prompt("Motivo do encerramento do vínculo (o histórico é mantido; nada é enviado ao telefone):");
    if (!reason?.trim()) return;
    try { await rpc("mdm_end_contract", { _contract_id: id, _reason: reason }); toast.success("Vínculo encerrado."); await refresh(); } catch (e) { toast.error((e as Error).message); }
  }
  async function anonymize(id: string) {
    const reason = window.prompt("Anonimizar os dados pessoais deste fiador (nome, CPF, contatos e endereço). O vínculo histórico continua. Motivo:");
    if (!reason?.trim()) return;
    try { await rpc("mdm_anonymize_guarantor", { _guarantor_id: id, _reason: reason }); toast.success("Dados do fiador anonimizados."); await refresh(); } catch (e) { toast.error((e as Error).message); }
  }

  const p = data?.person;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader><DialogTitle>{p?.name ?? "Cliente"}</DialogTitle></DialogHeader>
        {isLoading ? <p className="text-sm text-muted-foreground">Carregando…</p> : error || !data || !p ? <p className="text-sm text-destructive">{(error as Error)?.message}</p> : edit ? (
          <div className="space-y-3">
            <p className="font-semibold">Editar {edit.kind}</p>
            <PersonFields value={edit.form} onChange={(form) => setEdit({ ...edit, form })} />
            <div className="flex gap-2"><Button disabled={busy} onClick={saveEdit}>{busy ? "Salvando…" : "Salvar"}</Button><Button variant="ghost" onClick={() => setEdit(null)}>Cancelar</Button></div>
          </div>
        ) : (
          <div className="space-y-4 text-sm">
            {!data.full && <p className="flex items-center gap-2 rounded-lg border bg-muted/40 p-2 text-xs"><Lock className="h-3.5 w-3.5" />CPF, nascimento e endereço completos ficam ocultos: sua permissão não inclui dados completos de clientes e fiadores.</p>}
            <Section title="Dados pessoais" action={canEdit && data.full ? <Button size="sm" variant="outline" onClick={() => setEdit({ kind: "cliente", id: data.id, form: personFromProfile(p) })}>Editar</Button> : null}>
              <Grid items={[["CPF", p.cpf ? p.cpf.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4") : p.cpf_masked], ["Nascimento", data.full ? day(p.birth_date) : "Oculto"],
                ["WhatsApp", p.whatsapp], ["Telefone adicional", p.phone2], ["E-mail", p.email], ["Cliente desde", day(data.created_at)]]} />
            </Section>
            <Section title="Endereço">
              <Grid items={[["Rua", data.full ? [p.street, p.street_number].filter(Boolean).join(", ") || null : "Oculto"], ["Complemento", data.full ? p.complement : "Oculto"],
                ["Bairro", p.district], ["Cidade/UF", [p.city, p.state].filter(Boolean).join("/") || null], ["CEP", data.full ? p.cep : "Oculto"]]} />
              {data.full && !p.street && data.address_text && <p className="mt-1 text-muted-foreground">Endereço do cadastro: {data.address_text}</p>}
            </Section>
            <Section title="Documentos">
              <ClientDocuments storeId={storeId} clientId={clientId} canEdit={canEdit} full={data.full} />
            </Section>
            <Section title="Telefones e contratações">
              <ul className="space-y-2">
                {data.contracts.map((k) => (
                  <li key={k.id} className="rounded-lg border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button className="text-left font-medium underline-offset-2 hover:underline" onClick={() => onOpenPhone(k.phone.id)}>{k.phone.model}{k.phone.storage ? ` ${k.phone.storage}` : ""}{k.phone.color ? ` · ${k.phone.color}` : ""}</button>
                      <div className="flex items-center gap-2"><EnrollmentBadge status={k.phone.status} /><Badge variant={k.status === "ativo" ? "secondary" : "outline"}>{k.status === "ativo" ? "Vínculo ativo" : "Encerrado"}</Badge></div>
                    </div>
                    <p className="text-muted-foreground">{k.phone.serial_hint ? `Série •••${k.phone.serial_hint}` : `IMEI •••${k.phone.imei_hint}`} · {MODALITY_LABEL[k.modality]}{k.modality_note ? ` (${k.modality_note})` : ""} · entrega {day(k.delivered_on)}{k.reference ? ` · ref. ${k.reference}` : ""}</p>
                    {k.sale_id && <Link to="/app/vendas/$id" params={{ id: k.sale_id }} className="text-gold underline-offset-2 hover:underline">Ver a venda no Gestão</Link>}
                    {k.guarantor ? (
                      <div className="mt-2 rounded-md bg-muted/40 p-2">
                        <p><b>Fiador:</b> {k.guarantor.name}{k.guarantor.relation ? ` (${k.guarantor.relation})` : ""} · {k.guarantor.cpf_masked ?? "sem CPF"}{k.guarantor.whatsapp ? ` · ${k.guarantor.whatsapp}` : ""}</p>
                        <p className="text-xs text-muted-foreground">Cadastro do fiador não equivale à garantia formalizada.</p>
                        {!k.guarantor.anonymized && (
                          <div className="mt-1 flex flex-wrap gap-2">
                            {canEdit && data.full && <Button size="sm" variant="ghost" onClick={() => setEdit({ kind: "fiador", id: k.guarantor!.id, form: personFromProfile(k.guarantor!) })}>Editar fiador</Button>}
                            {k.status === "encerrado" && <Button size="sm" variant="ghost" onClick={() => anonymize(k.guarantor!.id)}>Anonimizar fiador</Button>}
                          </div>
                        )}
                      </div>
                    ) : <p className="mt-1 text-xs text-muted-foreground">Sem fiador nesta contratação.</p>}
                    {k.notes && <p className="mt-1">{k.notes}</p>}
                    {k.status === "encerrado" && <p className="mt-1 text-xs text-muted-foreground">Encerrado em {day(k.ended_at)}{k.end_reason ? `: ${k.end_reason}` : ""}</p>}
                    {k.status === "ativo" && canEdit && <Button size="sm" variant="ghost" className="mt-1" onClick={() => endContract(k.id)}>Encerrar vínculo</Button>}
                  </li>
                ))}
              </ul>
            </Section>
            <Section title="Vendas e financeiro do cliente no Gestão">
              {sales.length === 0 ? <p className="text-muted-foreground">Nenhuma venda registrada para este cliente (ou sua permissão não mostra vendas). Parcelas e recebimentos dos clientes ficam em Vendas e Financeiro, separados do financeiro do MDM.</p>
                : <ul className="divide-y">{sales.map((s) => <li key={s.id} className="flex justify-between py-1.5"><Link to="/app/vendas/$id" params={{ id: s.id }} className="underline-offset-2 hover:underline">Venda nº {s.receipt_number ?? "—"} · {day(s.created_at)}</Link><span className="tabular-nums">{formatBRL(s.total)}</span></li>)}</ul>}
            </Section>
            {p.notes && <Section title="Observações"><p className="whitespace-pre-wrap">{p.notes}</p></Section>}
            <Section title="Histórico de alterações">
              {data.history.length === 0 ? <p className="text-muted-foreground">Sem registros.</p> : (
                <ul className="divide-y">{data.history.map((h, i) => (
                  <li key={i} className="py-1.5"><b>{ACTIVITY_LABEL[h.action] ?? h.action}</b>{h.fields.length ? `: ${h.fields.map((f) => FIELD_LABEL[f] ?? f).join(", ")}` : ""}
                    <span className="block text-xs text-muted-foreground">{formatDateTime(h.created_at)} · {h.actor}</span></li>
                ))}</ul>
              )}
            </Section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section className="rounded-xl border p-3"><div className="mb-2 flex items-center justify-between gap-2"><h3 className="font-semibold">{title}</h3>{action}</div>{children}</section>;
}
function Grid({ items }: { items: Array<[string, string | null | undefined]> }) {
  return <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">{items.map(([k, v]) => <div key={k} className="flex gap-2"><dt className="text-muted-foreground">{k}:</dt><dd>{v || "—"}</dd></div>)}</dl>;
}
