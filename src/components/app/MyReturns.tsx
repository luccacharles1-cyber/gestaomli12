import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { CalendarClock, Check, MessageCircle, MessageSquare } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { STAGE_LABEL, classifyReturns, localDateISO, nextBusinessDayISO, returnAtISO, whatsappUrl, type ReturnItem, type Stage } from "@/lib/crm";
import { formatDate, todayISO } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Opp = { id: string; owner_id: string; stage: string; client_id: string; desired_model: string | null };
type Task = { id: string; opportunity_id: string | null; due_at: string; done_at: string | null; title: string };
type Client = { id: string; name: string; whatsapp: string | null };
type Item = ReturnItem<Opp, Task>;

/** Clientes e CRM → Meus retornos: negociações em aberto do usuário, por data do retorno (reaproveita crm_tasks). */
export function MyReturns({ storeId, userId, opps, tasks, clients, conversationOf, run }: {
  storeId: string; userId: string; opps: Opp[]; tasks: Task[]; clients: Client[];
  conversationOf: (c: Client) => { id: string } | undefined;
  run: (p: PromiseLike<{ error: { message: string } | null }>, ok: string) => Promise<boolean>;
}) {
  const today = todayISO();
  const r = classifyReturns(opps, tasks, userId, today);
  const [edit, setEdit] = useState<Item | null>(null);
  const [date, setDate] = useState("");

  function openReschedule(it: Item) { setEdit(it); setDate(it.task && localDateISO(it.task.due_at) > today ? localDateISO(it.task.due_at) : nextBusinessDayISO(today)); }

  async function saveDate() {
    if (!edit || !date) return;
    if (date < today) return;
    const ok = edit.task
      ? await run(supabase.from("crm_tasks").update({ due_at: returnAtISO(date) }).eq("id", edit.task.id), `Retorno remarcado para ${formatDate(date)}.`)
      : await run(supabase.from("crm_tasks").insert({ store_id: storeId, client_id: edit.opp.client_id, opportunity_id: edit.opp.id, assigned_to: userId, title: "Retorno da negociação", due_at: returnAtISO(date) }), `Retorno marcado para ${formatDate(date)}.`);
    if (ok) setEdit(null);
  }

  const Row = ({ it, tone }: { it: Item; tone?: "late" }) => {
    const c = clients.find((x) => x.id === it.opp.client_id);
    const conv = c ? conversationOf(c) : undefined;
    const wa = whatsappUrl(c?.whatsapp);
    return (
      <li className="flex flex-wrap items-center gap-3 p-3 text-sm">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{c?.name ?? "—"}</p>
          <p className="text-xs text-muted-foreground">
            {it.opp.desired_model ? <>{it.opp.desired_model} · </> : null}{STAGE_LABEL[it.opp.stage as Stage] ?? it.opp.stage}
            {it.task && <> · <span className={tone === "late" ? "text-destructive" : ""}>retorno {formatDate(localDateISO(it.task.due_at))}</span></>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {conv ? <Button asChild size="sm" variant="outline"><Link to="/app/atendimento" search={{ conversa: conv.id }}><MessageSquare className="mr-1 h-4 w-4" />Conversa</Link></Button>
            : wa ? <Button asChild size="sm" variant="outline"><a href={wa} target="_blank" rel="noreferrer"><MessageCircle className="mr-1 h-4 w-4" />WhatsApp</a></Button> : null}
          <Button size="sm" variant="outline" onClick={() => openReschedule(it)}><CalendarClock className="mr-1 h-4 w-4" />{it.task ? "Remarcar" : "Marcar retorno"}</Button>
          {it.task && <Button size="sm" onClick={() => run(supabase.from("crm_tasks").update({ done_at: new Date().toISOString() }).eq("id", it.task!.id), "Retorno concluído.")}><Check className="mr-1 h-4 w-4" />Concluir</Button>}
        </div>
      </li>
    );
  };

  const Section = ({ title, items, empty, tone }: { title: string; items: Item[]; empty: string; tone?: "late" }) => (
    <section className="space-y-2">
      <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{title} <Badge variant="secondary" className={tone === "late" && items.length ? "bg-destructive/10 text-destructive" : ""}>{items.length}</Badge></h3>
      <ul className="divide-y rounded-xl border bg-card">
        {items.map((it) => <Row key={it.opp.id} it={it} {...(tone ? { tone } : {})} />)}
        {!items.length && <li className="p-4 text-sm text-muted-foreground">{empty}</li>}
      </ul>
    </section>
  );

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">Negociações em aberto sob sua responsabilidade. Ao mover para “{STAGE_LABEL.proposta}”, o retorno é marcado sozinho para o próximo dia útil. Negociações concluídas ou perdidas saem desta lista.</p>
      <Section title="Hoje" items={r.hoje} empty="Nenhum retorno para hoje." />
      <Section title="Atrasados" items={r.atrasados} empty="Nenhum retorno atrasado." tone="late" />
      <Section title="Sem retorno marcado" items={r.semRetorno} empty="Todas as negociações em aberto têm retorno marcado." />
      {r.futuros.length > 0 && <Section title="Próximos retornos" items={r.futuros} empty="" />}

      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{edit?.task ? "Remarcar retorno" : "Marcar retorno"}</DialogTitle></DialogHeader>
          <div className="space-y-1.5"><Label>Data do retorno</Label><Input type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} /></div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setDate(nextBusinessDayISO(today))}>Próximo dia útil</Button>
            <Button size="sm" variant="outline" onClick={() => setDate(nextBusinessDayISO(nextBusinessDayISO(today)))}>Em 2 dias úteis</Button>
          </div>
          <DialogFooter><Button variant="outline" onClick={() => setEdit(null)}>Cancelar</Button><Button disabled={!date || date < today} onClick={saveDate}>Salvar</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
