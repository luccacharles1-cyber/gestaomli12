import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDateTime } from "@/lib/format";
import {
  ACTIVITY_LABEL, ENROLLMENT_HINT, ENROLLMENT_LABEL, FIELD_LABEL, MODALITY_LABEL, hint, phoneErrors, type Enrollment, type MdmPhone, type Modality, type PhoneForm,
} from "@/lib/mdm-dashboard";
import { EnrollmentBadge, day, rpc, type Registry } from "./shared";
import { PhoneFields } from "./RegistrationDialog";

type Detail = {
  phone: MdmPhone & { provider_device_id: string | null };
  links: Array<{ id: string; status: "ativo" | "encerrado"; modality: Modality; modality_note: string | null; delivered_on: string | null; reference: string | null;
    created_at: string; ended_at: string | null; end_reason: string | null; client: { id: string; name: string }; guarantor: { name: string; relation: string | null } | null }>;
  commands: Array<{ id: string; command: string; status: string; requested_at: string; status_at: string | null; result_note: string | null }>;
  history: Array<{ action: string; fields: string[]; note: string | null; created_at: string; actor: string }>;
};

export function PhonesTab({ storeId, reg, canEdit, onNew, onOpen }: { storeId: string; reg: Registry; canEdit: boolean; onNew: () => void; onOpen: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<Enrollment | "">("");
  const [model, setModel] = useState("");
  const active = useMemo(() => new Map(reg.contracts.filter((c) => c.status === "ativo").map((c) => [c.phone_id, c.client_id])), [reg.contracts]);
  const models = useMemo(() => [...new Set(reg.phones.map((p) => p.model))].sort(), [reg.phones]);
  const list = reg.phones.filter((p) => {
    const client = active.get(p.id);
    const name = client ? reg.clientName.get(client) ?? "" : "";
    const t = q.trim().toLowerCase();
    return (!status || p.enrollment_status === status) && (!model || p.model === model)
      && (!t || name.toLowerCase().includes(t) || p.model.toLowerCase().includes(t) || (p.serial_number ?? "").toLowerCase().endsWith(t) || (p.imei1 ?? "").endsWith(t));
  });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por cliente, modelo ou final do serial/IMEI" />
        </div>
        <select className="h-10 rounded-md border bg-background px-3 text-sm" value={model} onChange={(e) => setModel(e.target.value)}>
          <option value="">Todos os modelos</option>{models.map((m) => <option key={m}>{m}</option>)}
        </select>
        <select className="h-10 rounded-md border bg-background px-3 text-sm" value={status} onChange={(e) => setStatus(e.target.value as Enrollment | "")}>
          <option value="">Todas as situações</option>{(Object.keys(ENROLLMENT_LABEL) as Enrollment[]).map((s) => <option key={s} value={s}>{ENROLLMENT_LABEL[s]}</option>)}
        </select>
        {canEdit && <Button onClick={onNew}><Plus className="h-4 w-4" />Adicionar iPhone</Button>}
      </div>
      <p className="text-xs text-muted-foreground">"Gerenciado" é a situação da inscrição no MDM. "Última comunicação" é a data informada pela integração com o fornecedor; sem integração, aparece "Sem dados da integração".</p>
      {reg.phones.length === 0 ? (
        <div className="rounded-xl border bg-card p-6 text-center text-sm">
          <p className="font-semibold">Nenhum iPhone cadastrado.</p>
          {canEdit && <Button className="mt-4" onClick={onNew}>Adicionar iPhone</Button>}
        </div>
      ) : (
        <>
          <div className="hidden overflow-x-auto rounded-xl border bg-card md:block">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase text-muted-foreground"><tr className="border-b">
                <th className="p-3">Modelo</th><th className="p-3">Cliente vinculado</th><th className="p-3">Identificação</th><th className="p-3">Inscrição no MDM</th><th className="p-3">Última comunicação</th><th className="p-3">Cadastro</th><th className="p-3" />
              </tr></thead>
              <tbody className="divide-y">
                {list.map((p) => {
                  const c = active.get(p.id);
                  return (
                    <tr key={p.id}>
                      <td className="p-3 font-medium">{p.model}{p.storage ? ` ${p.storage}` : ""}</td>
                      <td className="p-3">{c ? reg.clientName.get(c) ?? "—" : <span className="text-muted-foreground">Sem vínculo ativo</span>}</td>
                      <td className="p-3 tabular-nums">{hint(p.serial_number, p.imei1)}</td>
                      <td className="p-3"><EnrollmentBadge status={p.enrollment_status} /></td>
                      <td className="p-3">{p.last_seen_at ? formatDateTime(p.last_seen_at) : <span className="text-muted-foreground">Sem dados da integração</span>}</td>
                      <td className="p-3">{day(p.created_at)}</td>
                      <td className="p-3 text-right"><Button size="sm" variant="outline" onClick={() => onOpen(p.id)}>Ver detalhes</Button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ul className="space-y-2 md:hidden">
            {list.map((p) => {
              const c = active.get(p.id);
              return (
                <li key={p.id} className="rounded-xl border bg-card p-3 text-sm">
                  <div className="flex items-start justify-between gap-2"><p className="font-medium">{p.model}{p.storage ? ` ${p.storage}` : ""}</p><EnrollmentBadge status={p.enrollment_status} /></div>
                  <p className="text-muted-foreground">{c ? reg.clientName.get(c) : "Sem vínculo ativo"} · {hint(p.serial_number, p.imei1)}</p>
                  <p className="text-muted-foreground">Última comunicação: {p.last_seen_at ? formatDateTime(p.last_seen_at) : "sem dados da integração"}</p>
                  <Button size="sm" variant="outline" className="mt-2 w-full" onClick={() => onOpen(p.id)}>Ver detalhes</Button>
                </li>
              );
            })}
          </ul>
          {list.length === 0 && <p className="text-sm text-muted-foreground">Nenhum telefone com esses filtros.</p>}
        </>
      )}
    </div>
  );
}

export function PhoneDetailDialog({ phoneId, storeId, canEdit, canRemote, subActive, onClose, onOpenClient }: {
  phoneId: string; storeId: string; canEdit: boolean; canRemote: boolean; subActive: boolean; onClose: () => void; onOpenClient: (id: string) => void;
}) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["mdm-phone", phoneId], queryFn: () => rpc<Detail>("mdm_phone_detail", { _phone_id: phoneId }) });
  const [edit, setEdit] = useState<PhoneForm | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ["mdm-phone", phoneId] }), qc.invalidateQueries({ queryKey: ["mdm-registry", storeId] }), qc.invalidateQueries({ queryKey: ["mdm-clients", storeId] })]);

  async function act(fn: string, msg: string, confirmText: string) {
    if (!window.confirm(confirmText)) return;
    setBusy(true);
    try { await rpc(fn, { _phone_id: phoneId }); toast.success(msg); await refresh(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  async function saveEdit() {
    if (!edit) return;
    const errs = phoneErrors(edit);
    if (errs.length) { toast.error(errs[0]); return; }
    setBusy(true);
    try { await rpc("mdm_update_phone", { _phone_id: phoneId, _data: edit }); toast.success("Dados do telefone atualizados."); setEdit(null); await refresh(); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }

  const p = data?.phone;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader><DialogTitle>{p ? `${p.model}${p.storage ? ` ${p.storage}` : ""}` : "Telefone"}</DialogTitle></DialogHeader>
        {isLoading ? <p className="text-sm text-muted-foreground">Carregando…</p> : error || !data || !p ? <p className="text-sm text-destructive">{(error as Error)?.message}</p> : edit ? (
          <div className="space-y-3">
            <PhoneFields storeId={storeId} value={edit} onChange={setEdit} />
            <div className="flex gap-2"><Button disabled={busy} onClick={saveEdit}>Salvar</Button><Button variant="ghost" onClick={() => setEdit(null)}>Cancelar</Button></div>
          </div>
        ) : (
          <div className="space-y-4 text-sm">
            <Box title="Dados do telefone" action={canEdit ? <Button size="sm" variant="outline" onClick={() => setEdit({ model: p.model, color: p.color ?? "", storage: p.storage ?? "", serial_number: p.serial_number ?? "", imei1: p.imei1 ?? "", imei2: p.imei2 ?? "", device_id: p.device_id ?? "", notes: p.notes ?? "" })}>Editar</Button> : null}>
              <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                <Item k="Modelo" v={p.model} /><Item k="Cor" v={p.color} /><Item k="Armazenamento" v={p.storage} /><Item k="Número de série" v={p.serial_number} />
                <Item k="IMEI" v={p.imei1} /><Item k="IMEI 2" v={p.imei2} /><Item k="Estoque" v={p.device_id ? "Ligado a um aparelho do estoque" : "Sem referência"} /><Item k="Cadastrado em" v={day(p.created_at)} />
              </dl>
              {p.notes && <p className="mt-2 whitespace-pre-wrap text-muted-foreground">{p.notes}</p>}
            </Box>

            <Box title="Inscrição e supervisão no MDM">
              <div className="flex flex-wrap items-center gap-2"><EnrollmentBadge status={p.enrollment_status} /><span className="text-muted-foreground">{ENROLLMENT_HINT[p.enrollment_status]}</span></div>
              <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2">
                <Item k="Supervisionado" v={p.supervised == null ? "Não informado pelo fornecedor" : p.supervised ? "Sim" : "Não"} />
                <Item k="Versão do iOS" v={p.ios_version ?? "Não informada"} />
                <Item k="Última comunicação" v={p.last_seen_at ? formatDateTime(p.last_seen_at) : "Sem dados da integração"} />
                <Item k="Última sincronização" v={p.last_synced_at ? formatDateTime(p.last_synced_at) : "Aguardando sincronização"} />
                <Item k="Situação informada por" v={p.status_source === "fornecedor" ? "Fornecedor (integração)" : p.status_source === "administrador" ? "Equipe MLI" : "—"} />
                <Item k="Atualizada em" v={p.status_updated_at ? formatDateTime(p.status_updated_at) : "—"} />
              </dl>
              {p.status_note && <p className="mt-1 text-xs text-muted-foreground">{p.status_note}</p>}
              {canEdit && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {(p.enrollment_status === "local" || p.enrollment_status === "falha" || p.enrollment_status === "encerrado") && (
                    <Button size="sm" disabled={busy || !subActive} title={subActive ? undefined : "Disponível com o MDM ativo"}
                      onClick={() => act("mdm_phone_request_enroll", "Inscrição pedida. O telefone ocupa uma vaga até a confirmação.", "Pedir a inscrição deste telefone no MDM? Ele passa a ocupar uma vaga do plano.")}>Pedir inscrição no MDM</Button>
                  )}
                  {p.enrollment_status === "pendente" && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => act("mdm_phone_withdraw_enroll", "Pedido retirado; a vaga foi liberada.", "Retirar o pedido de inscrição? A vaga é liberada.")}>Retirar pedido</Button>
                  )}
                </div>
              )}
              {!subActive && <p className="mt-2 text-xs text-muted-foreground">A inscrição de telefones fica disponível quando o MDM estiver ativo.</p>}
            </Box>

            <Box title="Cliente, contrato e fiador">
              {data.links.length === 0 ? <p className="text-muted-foreground">Sem vínculos.</p> : (
                <ul className="divide-y">{data.links.map((l) => (
                  <li key={l.id} className="py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button className="font-medium underline-offset-2 hover:underline" onClick={() => onOpenClient(l.client.id)}>{l.client.name}</button>
                      <Badge variant={l.status === "ativo" ? "secondary" : "outline"}>{l.status === "ativo" ? "Vínculo ativo" : `Encerrado em ${day(l.ended_at)}`}</Badge>
                    </div>
                    <p className="text-muted-foreground">{MODALITY_LABEL[l.modality]}{l.modality_note ? ` (${l.modality_note})` : ""} · desde {day(l.delivered_on ?? l.created_at)}{l.reference ? ` · ref. ${l.reference}` : ""}</p>
                    <p className="text-muted-foreground">Fiador: {l.guarantor ? `${l.guarantor.name}${l.guarantor.relation ? ` (${l.guarantor.relation})` : ""}` : "sem fiador"}</p>
                    {l.end_reason && <p className="text-xs text-muted-foreground">Motivo: {l.end_reason}</p>}
                  </li>
                ))}</ul>
              )}
            </Box>

            <Box title="Ações remotas">
              <p className="text-muted-foreground">Nenhuma ação remota disponível: ainda não há fornecedor de MDM integrado com suporte confirmado.{canRemote ? "" : " Sua permissão também não inclui ações remotas."} Bloqueio, apagamento ou remoção do gerenciamento nunca acontecem automaticamente por inadimplência ou cancelamento.</p>
              {data.commands.length > 0 && (
                <ul className="mt-2 divide-y">{data.commands.map((c) => <li key={c.id} className="py-1.5">{c.command} · <b>{c.status}</b> · pedido em {formatDateTime(c.requested_at)}{c.status_at ? ` · atualizado em ${formatDateTime(c.status_at)}` : ""}{c.result_note ? ` · ${c.result_note}` : ""}</li>)}</ul>
              )}
            </Box>

            <Box title="Histórico">
              {data.history.length === 0 ? <p className="text-muted-foreground">Sem registros.</p> : (
                <ul className="divide-y">{data.history.map((h, i) => (
                  <li key={i} className="py-1.5"><b>{ACTIVITY_LABEL[h.action] ?? h.action}</b>{h.fields.length ? `: ${h.fields.map((f) => FIELD_LABEL[f] ?? f).join(", ")}` : ""}
                    <span className="block text-xs text-muted-foreground">{formatDateTime(h.created_at)} · {h.actor}</span></li>
                ))}</ul>
              )}
            </Box>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Box({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section className="rounded-xl border p-3"><div className="mb-2 flex items-center justify-between gap-2"><h3 className="font-semibold">{title}</h3>{action}</div>{children}</section>;
}
function Item({ k, v }: { k: string; v: string | null | undefined }) {
  return <div className="flex gap-2"><dt className="text-muted-foreground">{k}:</dt><dd className="break-all">{v || "—"}</dd></div>;
}
