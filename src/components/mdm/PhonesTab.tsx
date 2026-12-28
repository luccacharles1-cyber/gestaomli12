import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { MoreHorizontal, Plus, Search } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { formatBRL } from "@/lib/money";
import { todayISO } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDateTime } from "@/lib/format";
import {
  ACTIVITY_LABEL, ENROLLMENT_HINT, ENROLLMENT_LABEL, FIELD_LABEL, MODALITY_LABEL, digits, hint, installmentState, phoneErrors, type Installment, type Enrollment, type MdmPhone, type Modality, type PhoneForm,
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

const PAGE = 10;

/** Tabela de telefones: Cliente, Modelo, Status MDM, Próxima parcela, Vencimento e ações. O status vem só da
 *  integração/equipe ("Cadastro local" e "Inscrição pendente" até lá); parcelas vêm do crediário do Gestão. */
export function PhonesTab({ storeId, reg, next, canEdit, onNew, onOpen, onOpenClient, search, filters = true, extra }: {
  storeId: string; reg: Registry; next: Map<string, Installment> | null; canEdit: boolean; onNew: () => void;
  onOpen: (id: string) => void; onOpenClient: (id: string) => void; search?: string; filters?: boolean; extra?: ReactNode;
}) {
  const [own, setOwn] = useState("");
  const q = search ?? own;
  const [status, setStatus] = useState<Enrollment | "">("");
  const [model, setModel] = useState("");
  const [page, setPage] = useState(0);
  const today = todayISO();
  const active = useMemo(() => new Map(reg.contracts.filter((c) => c.status === "ativo").map((c) => [c.phone_id, c])), [reg.contracts]);
  const models = useMemo(() => [...new Set(reg.phones.map((p) => p.model))].sort(), [reg.phones]);
  const d = digits(q);
  // CPF: a lista só tem o CPF mascarado; a busca por CPF é feita no servidor.
  const { data: docMatch = [] } = useQuery({
    queryKey: ["mdm-clients-doc", storeId, d],
    enabled: d.length === 11,
    queryFn: () => rpc<string[]>("mdm_clients_match_doc", { _store_id: storeId, _digits: d }),
  });
  const list = reg.phones.filter((p) => {
    const link = active.get(p.id);
    const name = link ? reg.clientName.get(link.client_id) ?? "" : "";
    const t = q.trim().toLowerCase();
    const textHit = !t || name.toLowerCase().includes(t) || p.model.toLowerCase().includes(t)
      || (p.serial_number ?? "").toLowerCase().includes(t)
      || (d.length >= 4 && ((p.imei1 ?? "").includes(d) || (p.imei2 ?? "").includes(d)))
      || (!!link && d.length === 11 && docMatch.includes(link.client_id));
    return (!status || p.enrollment_status === status) && (!model || p.model === model) && textHit;
  });
  const pages = Math.max(1, Math.ceil(list.length / PAGE));
  const cur = Math.min(page, pages - 1);
  const rows = list.slice(cur * PAGE, cur * PAGE + PAGE);
  const sel = "h-9 rounded-md border bg-background px-3 text-sm";

  const actions = (p: MdmPhone) => {
    const link = active.get(p.id);
    const inst = next?.get(p.id);
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Ações de ${p.model}`}><MoreHorizontal className="h-4 w-4" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onOpen(p.id)}>Ver detalhes do iPhone</DropdownMenuItem>
          {link && <DropdownMenuItem onSelect={() => onOpenClient(link.client_id)}>Ver cliente</DropdownMenuItem>}
          {inst && <DropdownMenuItem asChild><Link to="/app/financeiro/crediario/$id" params={{ id: inst.credit_id }}>Ver parcelas no crediário</Link></DropdownMenuItem>}
          {link?.sale_id && <DropdownMenuItem asChild><Link to="/app/vendas/$id" params={{ id: link.sale_id }}>Ver venda</Link></DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };
  const due = (p: MdmPhone) => {
    const i = next?.get(p.id);
    if (!next) return { value: "—", date: "—", late: false };
    if (!i) return { value: active.get(p.id)?.modality === "locacao" ? "Sem cobrança no Gestão" : "Sem parcela em aberto", date: "—", late: false };
    return { value: formatBRL(i.open), date: day(i.due_date), late: installmentState(i, today) === "atrasada" };
  };

  return (
    <div className="space-y-3">
      {filters && (
        <div className="flex flex-wrap items-center gap-2">
          {search === undefined && (
            <div className="relative min-w-56 flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="h-9 pl-9" value={own} onChange={(e) => { setOwn(e.target.value); setPage(0); }} placeholder="Buscar por cliente, CPF, IMEI ou modelo" />
            </div>
          )}
          <select className={sel} value={model} onChange={(e) => { setModel(e.target.value); setPage(0); }} aria-label="Modelo">
            <option value="">Todos os modelos</option>{models.map((m) => <option key={m}>{m}</option>)}
          </select>
          <select className={sel} value={status} onChange={(e) => { setStatus(e.target.value as Enrollment | ""); setPage(0); }} aria-label="Status MDM">
            <option value="">Todos os status</option>{(Object.keys(ENROLLMENT_LABEL) as Enrollment[]).map((s) => <option key={s} value={s}>{ENROLLMENT_LABEL[s]}</option>)}
          </select>
        </div>
      )}
      <div className="rounded-lg border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold">Telefones</h2>
            <p className="text-xs text-muted-foreground">{list.length} {list.length === 1 ? "registro" : "registros"}{list.length !== reg.phones.length ? ` de ${reg.phones.length}` : ""}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {extra}
            {canEdit && <Button size="sm" onClick={onNew} className="bg-gold text-gold-foreground hover:bg-gold/90"><Plus className="h-4 w-4" />Adicionar iPhone</Button>}
          </div>
        </div>
        {reg.phones.length === 0 ? (
          <div className="p-8 text-center text-sm">
            <p className="font-medium">Nenhum iPhone cadastrado.</p>
            <p className="mt-1 text-muted-foreground">Cadastre o cliente e o iPhone para acompanhar os telefones e as parcelas aqui.</p>
          </div>
        ) : list.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">Nenhum telefone com esses filtros.</p>
        ) : (
          <>
            <table className="hidden w-full text-sm md:table">
              <thead className="text-left text-xs text-muted-foreground"><tr className="border-b">
                <th className="px-4 py-2.5 font-medium">Cliente</th><th className="px-4 py-2.5 font-medium">Modelo</th><th className="px-4 py-2.5 font-medium">Status MDM</th>
                <th className="px-4 py-2.5 text-right font-medium">Próxima parcela</th><th className="px-4 py-2.5 font-medium">Vencimento</th><th className="w-12 px-2 py-2.5"><span className="sr-only">Ações</span></th>
              </tr></thead>
              <tbody className="divide-y">
                {rows.map((p) => {
                  const link = active.get(p.id);
                  const x = due(p);
                  return (
                    <tr key={p.id} className="hover:bg-muted/30">
                      <td className="px-4 py-2.5">{link ? <button className="text-left hover:underline" onClick={() => onOpenClient(link.client_id)}>{reg.clientName.get(link.client_id) ?? "—"}</button> : <span className="text-muted-foreground">Sem vínculo ativo</span>}</td>
                      <td className="px-4 py-2.5"><button className="text-left hover:underline" onClick={() => onOpen(p.id)}>{p.model}{p.storage ? ` ${p.storage}` : ""}</button><span className="block text-xs text-muted-foreground">{hint(p.serial_number, p.imei1)}</span></td>
                      <td className="px-4 py-2.5"><EnrollmentBadge status={p.enrollment_status} /></td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{x.value}</td>
                      <td className={cn("px-4 py-2.5 tabular-nums", x.late && "text-destructive")}>{x.date}{x.late ? " · em atraso" : ""}</td>
                      <td className="px-2 py-2.5 text-right">{actions(p)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <ul className="divide-y md:hidden">
              {rows.map((p) => {
                const link = active.get(p.id);
                const x = due(p);
                return (
                  <li key={p.id} className="flex items-start gap-2 px-4 py-3 text-sm">
                    <button className="min-w-0 flex-1 text-left" onClick={() => onOpen(p.id)}>
                      <span className="flex items-center justify-between gap-2"><span className="truncate font-medium">{link ? reg.clientName.get(link.client_id) : "Sem vínculo ativo"}</span><EnrollmentBadge status={p.enrollment_status} /></span>
                      <span className="block text-muted-foreground">{p.model}{p.storage ? ` ${p.storage}` : ""} · {hint(p.serial_number, p.imei1)}</span>
                      <span className={cn("block tabular-nums text-muted-foreground", x.late && "text-destructive")}>Próxima: {x.value}{x.date !== "—" ? ` · ${x.date}` : ""}</span>
                    </button>
                    {actions(p)}
                  </li>
                );
              })}
            </ul>
            {pages > 1 && (
              <div className="flex items-center justify-between border-t px-4 py-2.5 text-xs text-muted-foreground">
                <span>Página {cur + 1} de {pages}</span>
                <div className="flex gap-1">
                  <Button size="sm" variant="outline" disabled={cur === 0} onClick={() => setPage(cur - 1)}>Anterior</Button>
                  <Button size="sm" variant="outline" disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)}>Próxima</Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
      {next === null && reg.phones.length > 0 && <p className="text-xs text-muted-foreground">Parcelas e vencimentos aparecem para quem tem permissão de ver o financeiro.</p>}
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
