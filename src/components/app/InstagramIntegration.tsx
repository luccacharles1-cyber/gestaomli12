import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import {
  instagramConnectUrl,
  instagramDisconnect,
  instagramSyncHistory,
} from "@/lib/instagram.functions";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

const STATUS: Record<string, { label: string; variant: "secondary" | "destructive" | "outline" }> =
  {
    conectado: { label: "Conectado", variant: "secondary" },
    erro: { label: "Com erro", variant: "destructive" },
    expirado: { label: "Conexão expirada", variant: "destructive" },
    desconectado: { label: "Desconectado", variant: "outline" },
  };

/** Configurações › Integrações › Instagram. Conectar/Reconectar/Desconectar só para o proprietário. */
export function InstagramIntegration() {
  const { store, member } = useStore();
  const isOwner = member.role === "owner";
  const qc = useQueryClient();
  const connectUrl = useServerFn(instagramConnectUrl);
  const disconnect = useServerFn(instagramDisconnect);
  const sync = useServerFn(instagramSyncHistory);
  const [busy, setBusy] = useState(false);
  const key = ["ig-conn-full", store.id];
  const { data: conn } = useQuery({
    queryKey: key,
    queryFn: async () =>
      (
        await supabase
          .from("instagram_connections")
          .select(
            "username,name,status,status_reason,token_expires_at,history_note,last_webhook_at,connected_at",
          )
          .eq("store_id", store.id)
          .maybeSingle()
      ).data,
  });

  // Volta do Login do Instagram: mostra o resultado e limpa a URL.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const r = p.get("instagram");
    if (!r) return;
    if (r === "ok") toast.success("Instagram conectado.");
    else toast.error(p.get("motivo") ?? "Não foi possível conectar o Instagram.");
    p.delete("instagram");
    p.delete("motivo");
    window.history.replaceState(null, "", window.location.pathname + (p.toString() ? `?${p}` : ""));
    void qc.invalidateQueries({ queryKey: key });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ["ig-conn", store.id] });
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

  const active = conn && conn.status !== "desconectado";
  const st = STATUS[conn?.status ?? "desconectado"] ?? STATUS["desconectado"]!;
  return (
    <div className="space-y-3 rounded-xl border bg-card p-5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Instagram Direct (oficial da Meta)</h3>
        {conn ? (
          <Badge variant={st.variant}>{st.label}</Badge>
        ) : (
          <Badge variant="outline">Não conectado</Badge>
        )}
      </div>
      {active ? (
        <dl className="grid gap-1 sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">Conta</dt>
            <dd>
              @{conn.username ?? "—"}
              {conn.name ? ` · ${conn.name}` : ""}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Conectada em</dt>
            <dd>{new Date(conn.connected_at).toLocaleString("pt-BR")}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Acesso válido até</dt>
            <dd>
              {conn.token_expires_at
                ? new Date(conn.token_expires_at).toLocaleDateString("pt-BR")
                : "—"}{" "}
              (renovado sozinho com o uso)
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Última mensagem recebida da Meta</dt>
            <dd>
              {conn.last_webhook_at
                ? new Date(conn.last_webhook_at).toLocaleString("pt-BR")
                : "ainda nenhuma"}
            </dd>
          </div>
          {conn.status_reason && (
            <div className="sm:col-span-2">
              <dt className="text-muted-foreground">Motivo</dt>
              <dd className="text-destructive">{conn.status_reason}</dd>
            </div>
          )}
          {conn.history_note && (
            <div className="sm:col-span-2">
              <dt className="text-muted-foreground">Histórico</dt>
              <dd>{conn.history_note}</dd>
            </div>
          )}
        </dl>
      ) : (
        <p className="text-muted-foreground">
          Conecte a conta profissional do Instagram da loja para responder as DMs pelo Atendimento.
          O login é feito no próprio Instagram; não é preciso Página do Facebook.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Regras da Meta: a loja só responde até 24 horas depois da última mensagem do cliente, e o
        histórico inicial traz só as 20 mensagens mais recentes de cada conversa.
      </p>
      {isOwner ? (
        <div className="flex flex-wrap gap-2">
          {active ? (
            <>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void start()}>
                Reconectar
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || conn.status === "expirado"}
                onClick={() =>
                  void run(() => sync({ data: { storeId: store.id } }), "Histórico atualizado.")
                }
              >
                Carregar histórico
              </Button>
              <Button
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() => {
                  if (confirm("Desconectar o Instagram? As conversas já salvas continuam no CRM."))
                    void run(
                      () => disconnect({ data: { storeId: store.id } }),
                      "Instagram desconectado.",
                    );
                }}
              >
                Desconectar
              </Button>
            </>
          ) : (
            <Button size="sm" disabled={busy} onClick={() => void start()}>
              Conectar Instagram
            </Button>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Somente o proprietário conecta ou desconecta o Instagram.
        </p>
      )}
    </div>
  );
}
