// Filtro "Sem resposta" do Atendimento — funções puras. As linhas vêm de lead_pending_conversations,
// a mesma regra do alerta do Pushcut; aqui só montamos o que a lista mostra.
import { formatWait, leadDisplayName } from "./lead-alert";

export type PendingRow = {
  conv_id: string;
  client_name: string | null;
  phone: string;
  waiting_since: string;
  last_inbound_preview: string | null;
  last_inbound_at: string | null;
  /** Responsável pela conversa (0046); null = sem responsável. */
  assigned_to?: string | null;
};

export type QueueItem = { id: string; name: string; preview: string; wait: string; waitingSince: string; phone: string };

export function queueItems(rows: PendingRow[], now: Date): QueueItem[] {
  return [...rows]
    .sort((a, b) => new Date(a.waiting_since).getTime() - new Date(b.waiting_since).getTime())
    .map((r) => ({
      id: r.conv_id,
      name: leadDisplayName(r.client_name, r.phone),
      preview: r.last_inbound_preview?.trim() || "—",
      wait: formatWait((now.getTime() - new Date(r.waiting_since).getTime()) / 60_000),
      waitingSince: r.waiting_since,
      phone: r.phone,
    }));
}

/** Mesma busca da lista "Todas": por nome ou por número (só dígitos). */
export function matchesSearch(item: { name: string; phone: string }, term: string): boolean {
  const t = term.trim().toLowerCase();
  if (!t) return true;
  const digits = t.replace(/\D/g, "");
  return item.name.toLowerCase().includes(t) || (digits !== "" && item.phone.includes(digits));
}
