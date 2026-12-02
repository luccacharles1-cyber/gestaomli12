import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Lock, Plus, RefreshCw, Search, ShieldCheck, Unlock } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { maskImei } from "@/lib/finance";
import { STATUS_LABEL } from "@/lib/devices";
import { formatDateTime } from "@/lib/format";
import {
  EVENT_LABEL, FILTER_LABEL, MDM_INTEGRATION, MDM_MISSING, MDM_STATE_LABEL, OP_STATUS_LABEL,
  isConfirmedLocked, matchesFilter, matchesSearch, type CreditDeviceFilter, type CreditDeviceOp, type MdmState,
} from "@/lib/credit-devices";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type DeviceInfo = { id: string; model: string; storage: string | null; color: string | null; imei1: string | null; serial_number: string | null; status: string };
type Row = {
  id: string; device_id: string; op_status: CreditDeviceOp; mdm_state: MdmState; mdm_source: string | null; mdm_confirmed_at: string | null;
  contract_id: string | null; notes: string | null; created_at: string; updated_at: string;
  devices: DeviceInfo | null;
  credit_contracts: { id: string; status: string; clients: { name: string } | null; sales: { receipt_number: number | null } | null } | null;
};

/** Aparelhos da operação de crediário da loja ativa (mesma consulta da aba Aparelhos e do painel de Contratos). */
export function useCreditDeviceRows() {
  const { store, perms } = useStore();
  return useQuery({
    queryKey: ["credit-devices", store.id], enabled: perms.viewFinance,
    queryFn: async () => {
      const r = await supabase.from("credit_devices")
        .select("*, devices(id, model, storage, color, imei1, serial_number, status), credit_contracts(id, status, clients(name), sales(receipt_number))")
        .eq("store_id", store.id).order("updated_at", { ascending: false });
      if (r.error) throw r.error;
      return (r.data ?? []) as unknown as Row[];
    },
  });
}

const FILTERS: CreditDeviceFilter[] = ["todos", "estoque", "em_analise", "liberado", "vendido", "bloqueado"];
const opClass = (s: CreditDeviceOp) => s === "liberado" ? "bg-success/15 text-success" : s === "vendido" ? "" : s === "encerrado" ? "opacity-60" : "bg-gold-soft";
const deviceName = (d: DeviceInfo | null) => d ? [d.model, d.storage, d.color].filter(Boolean).join(" · ") : "Aparelho removido do estoque";

/** Visão "Aparelhos" dentro de Financeiro → Crediário. */
export function CreditDevices({ initialFilter = "todos" }: { initialFilter?: CreditDeviceFilter } = {}) {
  const { store, perms } = useStore();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<CreditDeviceFilter>(initialFilter);
  const [q, setQ] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [detail, setDetail] = useState<Row | null>(null);
  const [showMissing, setShowMissing] = useState(false);
  const key = ["credit-devices", store.id];
  const { data: rows = [], isLoading } = useCreditDeviceRows();
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f, rows.filter((r) => matchesFilter(r, f)).length])), [rows]);
  const list = rows.filter((r) => matchesFilter(r, filter) && matchesSearch(q, { model: r.devices?.model ?? null, imei: r.devices?.imei1 ?? null, client: r.credit_contracts?.clients?.name ?? null }));
  const refresh = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ["credit-device-events"] }); };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl text-sm text-muted-foreground">
          <p>Só os iPhones selecionados para a operação de crediário. <strong className="text-foreground">Liberado</strong> = apto para venda no crediário; isso é independente do bloqueio, que só aparece quando o MDM confirma.</p>
          <p className="mt-1 text-xs">{MDM_INTEGRATION ? `MDM: ${MDM_INTEGRATION.provider}` : "MDM não configurado"}{!MDM_INTEGRATION && <> · <button type="button" className="underline" onClick={() => setShowMissing((v) => !v)}>{showMissing ? "ocultar" : "ver o que falta"}</button></>}</p>
          {showMissing && !MDM_INTEGRATION && <ul className="mt-2 list-disc space-y-1 pl-4 text-xs">{MDM_MISSING.map((m) => <li key={m}>{m}</li>)}</ul>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={!MDM_INTEGRATION} title={MDM_INTEGRATION ? undefined : "MDM não configurado"}><RefreshCw className="mr-1 h-4 w-4" />Atualizar do MDM</Button>
          {perms.approveCredit && <Button size="sm" onClick={() => setAddOpen(true)}><Plus className="mr-1 h-4 w-4" />Cadastrar aparelho</Button>}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => (
          <Button key={f} size="sm" variant={filter === f ? "default" : "outline"} onClick={() => setFilter(f)}>{FILTER_LABEL[f]} <span className="ml-1 opacity-70">{counts[f]}</span></Button>
        ))}
        <div className="relative ml-auto w-full sm:w-72">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="h-9 pl-9" placeholder="Buscar por modelo, IMEI ou cliente" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead><tr className="border-b text-left text-xs text-muted-foreground">
            <th className="p-3">Aparelho</th><th className="p-3">IMEI</th><th className="p-3">Status</th><th className="hidden p-3 md:table-cell">MDM</th>
            <th className="hidden p-3 lg:table-cell">Atualizado</th><th className="hidden p-3 sm:table-cell">Cliente</th><th className="p-3" />
          </tr></thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.id} className="border-b last:border-0">
                <td className="p-3 font-medium">{deviceName(r.devices)}</td>
                <td className="p-3 font-mono text-xs">{maskImei(r.devices?.imei1) ?? "—"}</td>
                <td className="p-3"><Badge variant="secondary" className={opClass(r.op_status)}>{OP_STATUS_LABEL[r.op_status]}</Badge></td>
                <td className="hidden p-3 text-xs md:table-cell">{isConfirmedLocked(r) ? <span className="text-destructive">{MDM_STATE_LABEL.bloqueado}</span> : MDM_STATE_LABEL[r.mdm_state]}</td>
                <td className="hidden p-3 text-xs text-muted-foreground lg:table-cell">{formatDateTime(r.mdm_confirmed_at ?? r.updated_at)}</td>
                <td className="hidden p-3 sm:table-cell">
                  {r.credit_contracts ? <Link to="/app/financeiro/crediario/$id" params={{ id: r.credit_contracts.id }} className="hover:underline">{r.credit_contracts.clients?.name ?? "Contrato"}{r.credit_contracts.sales?.receipt_number ? ` · nº ${r.credit_contracts.sales.receipt_number}` : ""}</Link> : <span className="text-muted-foreground">—</span>}
                </td>
                <td className="p-3 text-right"><Button size="sm" variant="outline" onClick={() => setDetail(r)}>Detalhes</Button></td>
              </tr>
            ))}
            {!isLoading && rows.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">Nenhum iPhone na operação de crediário. {perms.approveCredit ? "Use “Cadastrar aparelho” para escolher um do estoque." : ""}</td></tr>}
            {rows.length > 0 && list.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">Nenhum aparelho neste filtro.</td></tr>}
          </tbody>
        </table>
      </div>

      {perms.approveCredit && <AddDeviceDialog open={addOpen} onOpenChange={setAddOpen} listed={new Set(rows.map((r) => r.device_id))} onSaved={refresh} />}
      <DeviceDetail row={detail} onClose={() => setDetail(null)} onSaved={() => { refresh(); setDetail(null); }} />
    </div>
  );
}

function AddDeviceDialog({ open, onOpenChange, listed, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; listed: Set<string>; onSaved: () => void }) {
  const { store } = useStore();
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const { data: stock = [], isLoading } = useQuery({
    queryKey: ["credit-stock", store.id], enabled: open,
    queryFn: async () => {
      const r = await supabase.from("devices").select("id, model, storage, color, imei1, serial_number, status")
        .eq("store_id", store.id).eq("category", "iPhone").neq("status", "devolvido_fornecedor").order("created_at", { ascending: false }).limit(1000);
      if (r.error) throw r.error;
      return (r.data ?? []) as DeviceInfo[];
    },
  });
  const found = stock.filter((d) => matchesSearch(q, { model: d.model, imei: d.imei1 })).slice(0, 50);

  async function save() {
    if (!pick || busy) return;
    setBusy(true);
    const { error } = await supabase.rpc("credit_device_add", note.trim() ? { _device_id: pick, _note: note.trim() } : { _device_id: pick });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    toast.success(listed.has(pick) ? "Este iPhone já estava na lista do crediário." : "iPhone incluído no crediário, em análise.");
    setPick(null); setNote(""); setQ(""); onOpenChange(false); onSaved();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Cadastrar aparelho no crediário</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">Escolha um iPhone do estoque. O cadastro do estoque é reaproveitado; quando a venda em crediário for concluída e o contrato criado, ele é vinculado ao cliente e ao contrato.</p>
        <Input placeholder="Buscar por modelo ou IMEI" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border text-sm">
          {found.map((d) => {
            const inList = listed.has(d.id);
            return (
              <li key={d.id}>
                <button type="button" disabled={inList} onClick={() => setPick(d.id)} className={`flex w-full items-center justify-between gap-2 p-3 text-left hover:bg-muted disabled:opacity-60 ${pick === d.id ? "bg-muted" : ""}`}>
                  <span><span className="font-medium">{deviceName(d)}</span><span className="block text-xs text-muted-foreground"><span className="font-mono">IMEI {maskImei(d.imei1) ?? "não informado"}</span> · estoque: {STATUS_LABEL[d.status as keyof typeof STATUS_LABEL] ?? d.status}</span></span>
                  {inList ? <Badge variant="secondary">Já na lista</Badge> : pick === d.id ? <Badge>Selecionado</Badge> : null}
                </button>
              </li>
            );
          })}
          {!isLoading && !found.length && <li className="p-3 text-muted-foreground">Nenhum iPhone do estoque encontrado.</li>}
        </ul>
        <div className="space-y-1.5"><Label>Observação (opcional)</Label><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex.: conferido, aguardando preparação" /></div>
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button><Button disabled={!pick || busy} onClick={save}>{busy ? "Cadastrando…" : "Cadastrar"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeviceDetail({ row, onClose, onSaved }: { row: Row | null; onClose: () => void; onSaved: () => void }) {
  const { store, perms } = useStore();
  const [target, setTarget] = useState<CreditDeviceOp | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const { data } = useQuery({
    queryKey: ["credit-device-events", row?.id], enabled: !!row,
    queryFn: async () => {
      const [ev, mem] = await Promise.all([
        supabase.from("credit_device_events").select("id, event, detail, actor, created_at").eq("credit_device_id", row!.id).order("created_at"),
        supabase.from("store_members").select("user_id, email").eq("store_id", store.id),
      ]);
      return { events: ev.data ?? [], members: mem.data ?? [] };
    },
  });
  const who = (uid: string | null) => data?.members.find((m) => m.user_id === uid)?.email ?? (uid ? "membro da equipe" : "sistema");

  async function changeStatus() {
    if (!row || !target || busy) return;
    if (!reason.trim()) { toast.error("Informe o motivo."); return; }
    setBusy(true);
    const { error } = await supabase.rpc("credit_device_set_status", { _id: row.id, _status: target, _reason: reason.trim() });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    toast.success(`Status alterado para ${OP_STATUS_LABEL[target]}.`);
    setTarget(null); setReason(""); onSaved();
  }

  const canManage = perms.approveCredit && row && row.op_status !== "vendido";
  const options: CreditDeviceOp[] = row ? (["em_analise", "liberado", "encerrado"] as CreditDeviceOp[]).filter((s) => s !== row.op_status) : [];

  return (
    <Dialog open={!!row} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader><DialogTitle>{deviceName(row?.devices ?? null)}</DialogTitle></DialogHeader>
        {row && (
          <div className="space-y-4 text-sm">
            <div className="grid gap-2 sm:grid-cols-3">
              <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">IMEI</p><p className="font-mono">{maskImei(row.devices?.imei1) ?? "—"}</p></div>
              <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Status operacional</p><Badge variant="secondary" className={opClass(row.op_status)}>{OP_STATUS_LABEL[row.op_status]}</Badge></div>
              <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Confirmado pelo MDM</p><p className={isConfirmedLocked(row) ? "text-destructive" : ""}>{isConfirmedLocked(row) ? MDM_STATE_LABEL.bloqueado : MDM_STATE_LABEL[row.mdm_state]}</p>{row.mdm_confirmed_at && <p className="text-[11px] text-muted-foreground">em {formatDateTime(row.mdm_confirmed_at)}</p>}</div>
            </div>
            <p>{row.credit_contracts ? <>Contrato: <Link to="/app/financeiro/crediario/$id" params={{ id: row.credit_contracts.id }} className="underline">{row.credit_contracts.clients?.name ?? "cliente"}{row.credit_contracts.sales?.receipt_number ? ` · venda nº ${row.credit_contracts.sales.receipt_number}` : ""}</Link></> : <span className="text-muted-foreground">Sem contrato. Será vinculado quando a venda em crediário for concluída e o contrato criado.</span>}</p>

            {canManage && (
              <div className="space-y-2 rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Alterar status operacional</p>
                <div className="flex flex-wrap gap-2">{options.map((s) => <Button key={s} size="sm" variant={target === s ? "default" : "outline"} onClick={() => setTarget(s)}>{s === "liberado" ? "Liberar para venda" : s === "em_analise" ? "Voltar para análise" : "Encerrar"}</Button>)}</div>
                {target && (
                  <>
                    <Textarea rows={2} placeholder="Motivo (obrigatório)" value={reason} onChange={(e) => setReason(e.target.value)} />
                    <div className="flex gap-2"><Button size="sm" disabled={busy} onClick={changeStatus}>{busy ? "Salvando…" : `Confirmar: ${OP_STATUS_LABEL[target]}`}</Button><Button size="sm" variant="ghost" onClick={() => { setTarget(null); setReason(""); }}>Cancelar</Button></div>
                  </>
                )}
              </div>
            )}

            <div className="space-y-2 rounded-lg border p-3">
              <p className="font-medium">MDM</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled><RefreshCw className="mr-1 h-4 w-4" />Atualizar do MDM</Button>
                <Button size="sm" variant="outline" disabled><ShieldCheck className="mr-1 h-4 w-4" />Restrições do iPhone</Button>
                <Button size="sm" variant="outline" disabled><Lock className="mr-1 h-4 w-4" />Solicitar bloqueio</Button>
                <Button size="sm" variant="outline" disabled><Unlock className="mr-1 h-4 w-4" />Solicitar desbloqueio</Button>
              </div>
              {!MDM_INTEGRATION && (
                <div className="text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">MDM não configurado — os controles ficam desativados. Falta:</p>
                  <ul className="mt-1 list-disc space-y-1 pl-4">{MDM_MISSING.map((m) => <li key={m}>{m}</li>)}</ul>
                </div>
              )}
            </div>

            <div>
              <p className="mb-1 text-xs text-muted-foreground">Histórico</p>
              <ul className="space-y-1 text-xs">
                {(data?.events ?? []).map((e) => {
                  const d = (e.detail ?? {}) as Record<string, string>;
                  const extra = e.event === "status" ? `${OP_STATUS_LABEL[d["de"] as CreditDeviceOp] ?? d["de"]} → ${OP_STATUS_LABEL[d["para"] as CreditDeviceOp] ?? d["para"]} · ${d["motivo"] ?? ""}` : d["motivo"] ?? d["note"] ?? "";
                  return <li key={e.id}><span className="text-muted-foreground">{formatDateTime(e.created_at)}</span> · {EVENT_LABEL[e.event] ?? e.event}{extra ? ` · ${extra}` : ""} · {who(e.actor)}</li>;
                })}
                {data && !data.events.length && <li className="text-muted-foreground">Sem registros.</li>}
              </ul>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
