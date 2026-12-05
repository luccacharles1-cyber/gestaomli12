// Atendimento: responsável pela conversa (assumir / redistribuir) e ações de CRM do lead
// (etapa, anotações, retorno). Tudo passa pelas regras do banco: assumir é atômico
// (conversation_claim), redistribuir é da gestão (conversation_assign) e o Vendedor só edita as
// próprias negociações (RLS). Nada aqui toca estoque, vendas ou financeiro.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarClock, Hand, StickyNote } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { STAGES, STAGE_LABEL, type Stage } from "@/lib/crm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type TeamMember = { user_id: string; email: string | null; role: string; can_attend_chats: boolean; deactivated_at: string | null };

export function memberLabel(team: TeamMember[] | undefined, userId: string | null, me: string): string {
  if (!userId) return "Sem responsável";
  if (userId === me) return "Você";
  const m = team?.find((t) => t.user_id === userId);
  return m?.email ?? "Membro da equipe";
}

/** Quem pode receber conversas: membros ativos que atendem (proprietário, Vendedor ou permissão de atendimento). */
export function attendants(team: TeamMember[] | undefined): TeamMember[] {
  return (team ?? []).filter((m) => !m.deactivated_at && (m.role === "owner" || m.role === "seller" || m.can_attend_chats));
}

const rpc = supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;

export function useTeam() {
  const { store } = useStore();
  return useQuery({
    queryKey: ["team-lite", store.id],
    staleTime: 60_000,
    queryFn: async () => ((await supabase.from("store_members").select("user_id,email,role,can_attend_chats,deactivated_at").eq("store_id", store.id)).data ?? []) as TeamMember[],
  });
}

export function ResponsibleControl({ conv }: { conv: { id: string; assigned_to: string | null } }) {
  const { store, perms, userId } = useStore();
  const qc = useQueryClient();
  const { data: team } = useTeam();
  const [busy, setBusy] = useState(false);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["conversations", store.id] }); void qc.invalidateQueries({ queryKey: ["conv-crm", conv.id] }); };

  async function claim() {
    setBusy(true);
    const { error } = await rpc("conversation_claim", { _conv: conv.id });
    setBusy(false);
    if (error) toast.error(error.message); else toast.success("Conversa assumida. Ela agora está em Meus leads.");
    refresh();
  }
  async function assign(user: string | null) {
    setBusy(true);
    const { error } = await rpc("conversation_assign", { _conv: conv.id, _user: user });
    setBusy(false);
    if (error) toast.error(error.message); else toast.success(user ? "Conversa redistribuída." : "Conversa devolvida para Sem responsável.");
    refresh();
  }

  if (perms.redistributeLeads) {
    return (
      <div className="flex items-center gap-2">
        {!conv.assigned_to && <Button size="sm" variant="outline" disabled={busy} onClick={claim}><Hand className="mr-1 h-4 w-4" />Assumir</Button>}
        <Select value={conv.assigned_to ?? "none"} disabled={busy} onValueChange={(v) => void assign(v === "none" ? null : v)}>
          <SelectTrigger className="h-8 w-52" aria-label="Responsável"><SelectValue placeholder="Responsável" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Sem responsável</SelectItem>
            {attendants(team).map((m) => <SelectItem key={m.user_id} value={m.user_id}>{m.user_id === userId ? `${m.email ?? "Você"} (você)` : m.email ?? "Membro"}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
    );
  }
  if (!conv.assigned_to) return <Button size="sm" disabled={busy} onClick={claim}><Hand className="mr-1 h-4 w-4" />Assumir conversa</Button>;
  return <Badge variant="secondary">Responsável: {memberLabel(team, conv.assigned_to, userId)}</Badge>;
}

type Opp = { id: string; stage: Stage; notes: string | null; owner_id: string; client_id: string };

/** Etapa, anotações e retorno da negociação ligada à conversa (fluxos existentes do CRM). */
export function LeadActions({ conv }: { conv: { id: string; client_id: string | null; opportunity_id: string | null } }) {
  const { store, userId, email } = useStore();
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const [task, setTask] = useState<{ title: string; due: string } | null>(null);
  const key = ["conv-opp", conv.opportunity_id];
  const { data: opp } = useQuery({
    queryKey: key, enabled: !!conv.opportunity_id,
    queryFn: async () => (await supabase.from("opportunities").select("id,stage,notes,owner_id,client_id").eq("id", conv.opportunity_id!).maybeSingle()).data as Opp | null,
  });
  if (!conv.opportunity_id || !opp) return null;

  async function patch(values: Partial<Pick<Opp, "stage" | "notes">>, ok: string) {
    const { data, error } = await supabase.from("opportunities").update(values).eq("id", opp!.id).select("id");
    if (error) toast.error(error.message);
    else if (!data?.length) toast.error("Só o responsável pela negociação ou a gestão podem alterá-la.");
    else toast.success(ok);
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ["conv-crm", conv.id] });
  }
  async function addNote() {
    const text = note.trim();
    if (!text) return;
    const stamp = `${new Date().toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })} · ${email ?? "equipe"}`;
    await patch({ notes: [opp!.notes?.trim(), `[${stamp}] ${text}`].filter(Boolean).join("\n") }, "Anotação registrada.");
    setNote("");
  }
  async function addTask() {
    if (!task?.title.trim() || !task.due) return;
    const { error } = await supabase.from("crm_tasks").insert({
      store_id: store.id, client_id: opp!.client_id, opportunity_id: opp!.id, assigned_to: userId,
      title: task.title.trim(), due_at: new Date(task.due).toISOString(),
    });
    if (error) { toast.error(error.message); return; }
    toast.success("Retorno agendado em Clientes e CRM → Lembretes.");
    setTask(null);
  }

  return (
    <div className="space-y-2 rounded-lg border p-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Etapa</span>
        <Select value={opp.stage} onValueChange={(v) => void patch({ stage: v as Stage }, "Etapa atualizada.")}>
          <SelectTrigger className="h-8 w-44" aria-label="Etapa do lead"><SelectValue /></SelectTrigger>
          <SelectContent>{STAGES.map((s) => <SelectItem key={s} value={s}>{STAGE_LABEL[s]}</SelectItem>)}</SelectContent>
        </Select>
        <Button size="sm" variant="outline" onClick={() => setTask(task ? null : { title: "Retorno ao cliente", due: "" })}><CalendarClock className="mr-1 h-4 w-4" />Agendar retorno</Button>
      </div>
      {task && (
        <div className="flex flex-wrap items-center gap-2">
          <Input className="h-8 w-56" value={task.title} onChange={(e) => setTask({ ...task, title: e.target.value })} aria-label="Título do retorno" />
          <Input className="h-8 w-52" type="datetime-local" value={task.due} onChange={(e) => setTask({ ...task, due: e.target.value })} aria-label="Data do retorno" />
          <Button size="sm" disabled={!task.title.trim() || !task.due} onClick={() => void addTask()}>Salvar retorno</Button>
        </div>
      )}
      <div className="flex items-center gap-2">
        <StickyNote className="h-4 w-4 shrink-0 opacity-70" />
        <Input className="h-8" placeholder="Anotação sobre o lead (fica no histórico da negociação)" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void addNote(); }} />
        <Button size="sm" variant="outline" disabled={!note.trim()} onClick={() => void addNote()}>Anotar</Button>
      </div>
      {opp.notes && <p className="max-h-24 overflow-y-auto whitespace-pre-wrap text-muted-foreground">{opp.notes}</p>}
      {opp.owner_id !== userId && <p className="text-muted-foreground">Negociação de outro responsável: alterações só pela gestão.</p>}
    </div>
  );
}
