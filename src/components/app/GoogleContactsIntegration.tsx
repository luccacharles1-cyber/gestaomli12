import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import {
  googleContactsCheck,
  googleContactsConnectUrl,
  googleContactsDisconnect,
  googleContactsSyncNow,
} from "@/lib/google-contacts.functions";
import { SYNC_STATUS_LABEL } from "@/lib/google-contacts";
import { formatWhatsAppPhone } from "@/lib/lead-alert";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

const STATUS: Record<string, { label: string; variant: "secondary" | "destructive" | "outline" }> = {
  conectado: { label: "Conectado", variant: "secondary" },
  erro: { label: "Com erro", variant: "destructive" },
  expirado: { label: "Acesso expirado", variant: "destructive" },
  desconectado: { label: "Desconectado", variant: "outline" },
};
const COUNTED = ["criado", "existente", "pendente", "erro", "sem_telefone"] as const;

/**
 * Configurações › Integrações › Google Contatos. Salva na agenda Google da loja (a mesma do iPhone)
 * quem chama no WhatsApp. Conectar/desconectar: proprietário. Verificar, sincronizar, tentar de novo
 * e incluir conversas recentes: quem gerencia a equipe.
 */
export function GoogleContactsIntegration() {
  const { store, member, perms } = useStore();
  const isOwner = member.role === "owner";
  const canManage = isOwner || perms.manageTeam;
  const qc = useQueryClient();
  const connectUrl = useServerFn(googleContactsConnectUrl);
  const disconnect = useServerFn(googleContactsDisconnect);
  const check = useServerFn(googleContactsCheck);
  const syncNow = useServerFn(googleContactsSyncNow);
  const [busy, setBusy] = useState(false);
  const key = ["google-contacts", store.id];

  const { data: conn } = useQuery({
    queryKey: [...key, "conn"],
    queryFn: async () =>
      (
        await supabase
          .from("google_contacts_connections")
          .select("google_email,status,status_reason,connected_at,checked_at,last_sync_at")
          .eq("store_id", store.id)
          .maybeSingle()
      ).data,
  });
  const active = Boolean(conn && conn.status !== "desconectado");
  const { data: queue } = useQuery({
    queryKey: [...key, "queue"],
    enabled: active && canManage,
    refetchInterval: 30_000,
    queryFn: async () => {
      const counts = await Promise.all(
        COUNTED.map(async (s) => {
          const r = await supabase.from("google_contact_sync").select("id", { count: "exact", head: true }).eq("store_id", store.id).eq("status", s);
          return [s, r.count ?? 0] as const;
        }),
      );
      const recent = await supabase
        .from("google_contact_sync")
        .select("id,phone_e164,saved_name,status,last_error,updated_at")
        .eq("store_id", store.id)
        .order("updated_at", { ascending: false })
        .limit(8);
      return { counts: Object.fromEntries(counts) as Record<string, number>, recent: recent.data ?? [] };
    },
  });

  // Volta do login do Google: mostra o resultado e limpa a URL.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const r = p.get("google");
    if (!r) return;
    if (r === "ok") toast.success("Conta Google conectada. Os próximos clientes do WhatsApp serão salvos nos contatos.");
    else toast.error(p.get("motivo") ?? "Não foi possível conectar a conta Google.");
    p.delete("google");
    p.delete("motivo");
    window.history.replaceState(null, "", window.location.pathname + (p.toString() ? `?${p}` : ""));
    void qc.invalidateQueries({ queryKey: key });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(fn: () => Promise<unknown>, ok: (r: unknown) => string) {
    setBusy(true);
    try {
      const r = await fn();
      toast.success(ok(r));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: key });
    }
  }
  async function start() {
    setBusy(true);
    try {
      const { url } = await connectUrl({ data: { storeId: store.id } });
      window.location.href = url;
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  }
  const rpcRun = async (fn: "google_contacts_retry" | "google_contacts_enqueue_recent") => {
    const r = fn === "google_contacts_retry"
      ? await supabase.rpc(fn, { _store: store.id })
      : await supabase.rpc(fn, { _store: store.id, _days: 30 });
    if (r.error) throw new Error(r.error.message);
    return r.data ?? 0;
  };

  const st = STATUS[conn?.status ?? "desconectado"] ?? STATUS["desconectado"]!;
  const fmt = (d: string | null | undefined) => (d ? new Date(d).toLocaleString("pt-BR") : "—");
  return (
    <div className="space-y-3 rounded-xl border bg-card p-5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Google Contatos (agenda do iPhone)</h3>
        {conn ? <Badge variant={st.variant}>{st.label}</Badge> : <Badge variant="outline">Não conectado</Badge>}
      </div>
      {active && conn ? (
        <dl className="grid gap-1 sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">Conta Google</dt>
            <dd>{conn.google_email ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Conectada em</dt>
            <dd>{fmt(conn.connected_at)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Último contato sincronizado</dt>
            <dd>{conn.last_sync_at ? fmt(conn.last_sync_at) : "ainda nenhum"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Última verificação</dt>
            <dd>{fmt(conn.checked_at)}</dd>
          </div>
          {conn.status_reason && (
            <div className="sm:col-span-2">
              <dt className="text-muted-foreground">Motivo</dt>
              <dd className="text-destructive">{conn.status_reason}</dd>
            </div>
          )}
        </dl>
      ) : (
        <p className="text-muted-foreground">
          Conecte a conta Google da loja para salvar automaticamente nos contatos o nome e o telefone de quem chama no
          WhatsApp. Com a mesma conta no iPhone da loja, o WhatsApp Business passa a mostrar o nome do cliente.
        </p>
      )}
      {active && canManage && queue && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            {COUNTED.map((s) => (
              <Badge key={s} variant={s === "erro" && queue.counts[s] ? "destructive" : "outline"}>
                {SYNC_STATUS_LABEL[s]}: {queue.counts[s] ?? 0}
              </Badge>
            ))}
          </div>
          {queue.recent.length > 0 && (
            <ul className="divide-y rounded-lg border">
              {queue.recent.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span>
                    {r.saved_name ?? (r.phone_e164 ? formatWhatsAppPhone(r.phone_e164) : "Sem telefone")}
                    {r.saved_name && r.phone_e164 ? <span className="text-muted-foreground"> · {formatWhatsAppPhone(r.phone_e164)}</span> : null}
                  </span>
                  <span className={r.status === "erro" ? "text-destructive" : "text-muted-foreground"} title={r.last_error ?? undefined}>
                    {SYNC_STATUS_LABEL[r.status] ?? r.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Só nome e telefone são enviados ao Google. Quem já está na agenda mantém o nome que está lá. A sincronização roda a
        cada 2 minutos, separada do atendimento: se o Google falhar, as conversas continuam chegando normalmente.
      </p>
      <div className="flex flex-wrap gap-2">
        {isOwner &&
          (active ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void start()}>
              Reconectar
            </Button>
          ) : (
            <Button size="sm" disabled={busy} onClick={() => void start()}>
              Conectar conta Google
            </Button>
          ))}
        {active && canManage && (
          <>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => check({ data: { storeId: store.id } }), (r) => `Acesso válido. A agenda tem ${(r as { total: number }).total} contato(s).`)}>
              Verificar
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || conn?.status === "expirado"}
              onClick={() =>
                void run(
                  () => syncNow({ data: { storeId: store.id } }),
                  (r) => {
                    const x = r as { claimed: number; created: number; existing: number; failed: number; uncertain: number; expired: number };
                    return x.claimed ? `Criados ${x.created}, já na agenda ${x.existing}, com erro ${x.failed + x.uncertain + x.expired}.` : "Nada na fila agora.";
                  },
                )
              }
            >
              Sincronizar agora
            </Button>
            {Boolean(queue?.counts["erro"]) && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => rpcRun("google_contacts_retry"), (n) => `${n} contato(s) voltaram para a fila.`)}>
                Tentar de novo os erros
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                if (confirm("Incluir na fila quem conversou pelo WhatsApp nos últimos 30 dias? Quem já está na agenda não é duplicado."))
                  void run(() => rpcRun("google_contacts_enqueue_recent"), (n) => `${n} conversa(s) incluída(s) na fila.`);
              }}
            >
              Incluir conversas dos últimos 30 dias
            </Button>
          </>
        )}
        {isOwner && active && (
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => {
              if (confirm("Desconectar a conta Google? Os contatos já salvos continuam na agenda."))
                void run(() => disconnect({ data: { storeId: store.id } }), () => "Conta Google desconectada.");
            }}
          >
            Desconectar
          </Button>
        )}
      </div>
      {!isOwner && <p className="text-xs text-muted-foreground">Somente o proprietário conecta ou desconecta a conta Google.</p>}
    </div>
  );
}
