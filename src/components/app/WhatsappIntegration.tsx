import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { connectWhatsapp, whatsappDiagnostics } from "@/lib/whatsapp.functions";
import {
  ATTENTION_MESSAGE,
  NEXT_STEP,
  STATUS_LABEL,
  canSend,
  isConnectionStatus,
} from "@/lib/whatsapp-health";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type Result = { kind: "ok" | "falha" | "aviso"; title: string; text: string; step?: string };
const when = (v: unknown) =>
  typeof v === "string" && v ? new Date(v).toLocaleString("pt-BR") : "—";

export function WhatsappIntegration() {
  const { store, member } = useStore();
  const isOwner = member.role === "owner";
  const qc = useQueryClient();
  const connect = useServerFn(connectWhatsapp);
  const diagnose = useServerFn(whatsappDiagnostics);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState("");
  const [reconnecting, setReconnecting] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const key = ["wa-conn-full", store.id];
  const { data: conn } = useQuery({
    queryKey: key,
    queryFn: async () =>
      (
        await supabase
          .from("whatsapp_connections")
          .select("*")
          .eq("store_id", store.id)
          .maybeSingle()
      ).data,
  });
  // Só o dono: o que o token da Meta alcança (contas, números e se o app recebe os eventos).
  const diag = useQuery({
    queryKey: ["wa-diag", store.id],
    enabled: isOwner,
    retry: false,
    staleTime: 60_000,
    queryFn: () => diagnose({ data: { storeId: store.id } }),
  });
  const numbers = (diag.data?.accounts ?? []).flatMap((a) => a.numbers);

  async function run(phoneNumberId?: string) {
    setBusy(true);
    setResult(null);
    try {
      const r = await connect({
        data: { storeId: store.id, ...(phoneNumberId ? { phoneNumberId } : {}) },
      });
      if (r.outcome === "ok") {
        toast.success("Conexão do WhatsApp verificada. Envios liberados.");
        setResult({
          kind: "ok",
          title: "Conexão verificada",
          text: [r.message, ...(r.warnings ?? [])].join(" "),
        });
        setReconnecting(false);
        setPick("");
      } else if (r.outcome === "evento_novo" || r.outcome === "inconclusivo") {
        toast.warning(r.message);
        setResult({ kind: "aviso", title: "Verificação não concluída", text: r.message });
      } else {
        toast.error("A conexão não foi confirmada.");
        setResult({
          kind: "falha",
          title: "A conexão não foi confirmada",
          text: r.message,
          step: r.nextStep,
        });
      }
    } catch (e) {
      toast.error((e as Error).message);
      setResult({ kind: "falha", title: "Não foi possível verificar", text: (e as Error).message });
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ["wa-conn", store.id] });
      void qc.invalidateQueries({ queryKey: ["wa-diag", store.id] });
    }
  }
  function cancelReconnect() {
    setReconnecting(false);
    setPick("");
    setResult({ kind: "aviso", title: "Reconexão cancelada", text: "Nada foi alterado." });
  }

  const d = (conn?.details ?? {}) as Record<string, string | boolean>;
  const status = isConnectionStatus(conn?.status) ? conn.status : null;
  const healthy = canSend(conn?.status);
  const validation = (conn?.validation ?? null) as Record<string, unknown> | null;
  const picker = (
    <Select value={pick} onValueChange={setPick}>
      <SelectTrigger className="w-full sm:w-72" aria-label="Número do WhatsApp">
        <SelectValue
          placeholder={
            diag.isLoading ? "Carregando números da Meta…" : "Escolha o número desta loja"
          }
        />
      </SelectTrigger>
      <SelectContent>
        {numbers.map((n) => (
          <SelectItem key={n.id} value={n.id} disabled={n.linkedElsewhere}>
            {n.display}
            {n.name ? ` · ${n.name}` : ""}
            {n.coexistence ? " · app do celular" : ""}
            {n.linkedElsewhere ? " · já usado em outra loja" : ""}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  return (
    <div className="space-y-3 rounded-xl border bg-card p-5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">WhatsApp Business (oficial da Meta)</h3>
        {conn ? (
          <Badge variant={healthy ? "secondary" : "destructive"}>
            {status ? STATUS_LABEL[status] : conn.status}
          </Badge>
        ) : (
          <Badge variant="outline">Não conectado</Badge>
        )}
      </div>
      {conn && !healthy && (
        <div
          role="alert"
          className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3"
        >
          <p className="font-medium">{ATTENTION_MESSAGE}</p>
          {status && NEXT_STEP[status] && (
            <p className="text-xs text-muted-foreground">{NEXT_STEP[status]}</p>
          )}
          {!isOwner && (
            <p className="text-xs text-muted-foreground">
              Somente o proprietário da loja pode verificar ou reconectar.
            </p>
          )}
        </div>
      )}
      {conn ? (
        <dl className="grid gap-1 sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">Número</dt>
            <dd>{conn.display_phone}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Nome exibido</dt>
            <dd>{conn.verified_name ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Ambiente</dt>
            <dd>
              {conn.mode === "producao" ? "Pronto para uso real" : "Teste / em ativação na Meta"}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Também no app do celular</dt>
            <dd>{d["is_on_biz_app"] ? "Sim (coexistência)" : "Não"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Última verificação confirmada</dt>
            <dd>{when(conn.validated_at)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Última atualização</dt>
            <dd>{when(conn.checked_at)}</dd>
          </div>
        </dl>
      ) : (
        <p className="text-muted-foreground">
          O número conectado ao MLI Gestão ainda não foi vinculado a esta loja.
        </p>
      )}

      {result && (
        <div
          role="status"
          className={`rounded-lg border p-3 text-xs ${result.kind === "ok" ? "border-emerald-500/40 bg-emerald-500/10" : result.kind === "falha" ? "border-destructive/40 bg-destructive/10" : "border-amber-500/40 bg-amber-500/10"}`}
        >
          <p className="font-medium">{result.title}</p>
          <p>{result.text}</p>
          {result.step && <p className="mt-1 text-muted-foreground">{result.step}</p>}
        </div>
      )}

      {isOwner && (
        <div className="space-y-2">
          {conn && !reconnecting && (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => void run()} disabled={busy}>
                {busy ? "Verificando…" : "Verificar conexão"}
              </Button>
              <Button
                variant={healthy ? "ghost" : "default"}
                disabled={busy}
                onClick={() => {
                  setResult(null);
                  setPick(conn.phone_number_id);
                  setReconnecting(true);
                }}
              >
                Reconectar WhatsApp
              </Button>
            </div>
          )}
          {conn && reconnecting && (
            <div className="space-y-2 rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">
                Confirme o número desta loja. O vínculo, as conversas e o histórico são mantidos; a
                conexão só volta a enviar depois de confirmada na Meta.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {picker}
                <Button onClick={() => void run(pick)} disabled={busy || !pick}>
                  {busy ? "Reconectando…" : "Reconectar"}
                </Button>
                <Button variant="ghost" onClick={cancelReconnect} disabled={busy}>
                  Cancelar
                </Button>
              </div>
            </div>
          )}
          {!conn && (
            <div className="flex flex-wrap items-center gap-2">
              {picker}
              <Button onClick={() => void run(pick)} disabled={busy || !pick}>
                {busy ? "Vinculando…" : "Vincular WhatsApp a esta loja"}
              </Button>
            </div>
          )}
        </div>
      )}
      {!isOwner && (
        <p className="text-xs text-muted-foreground">
          Somente o proprietário gerencia a integração.
        </p>
      )}

      <details className="rounded-lg border p-3 text-xs">
        <summary className="cursor-pointer font-medium">Detalhes técnicos</summary>
        <div className="mt-2 space-y-2">
          {conn && (
            <dl className="grid gap-1 sm:grid-cols-2">
              <div>
                <dt className="text-muted-foreground">Último aviso da Meta</dt>
                <dd>{conn.last_event ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Data do aviso</dt>
                <dd>
                  {when(conn.last_event_at)}
                  {conn.last_event_received_at
                    ? ` (recebido ${when(conn.last_event_received_at)})`
                    : ""}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Resultado da última verificação</dt>
                <dd>
                  {String(validation?.["outcome"] ?? "—")}
                  {validation?.["at"] ? ` · ${when(validation["at"])}` : ""}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Mensagem</dt>
                <dd className="break-words">
                  {String(validation?.["message"] ?? conn.last_error ?? "—")}
                </dd>
              </div>
              {Array.isArray(validation?.["codes"]) &&
                (validation["codes"] as unknown[]).length > 0 && (
                  <div>
                    <dt className="text-muted-foreground">Códigos da Meta</dt>
                    <dd>{(validation["codes"] as unknown[]).join(", ")}</dd>
                  </div>
                )}
            </dl>
          )}
          {isOwner && diag.error && (
            <p className="text-destructive">
              Não foi possível consultar o token da Meta: {(diag.error as Error).message}
            </p>
          )}
          {isOwner && diag.data && (
            <div>
              <p className="font-medium">Acesso do token da Meta</p>
              <p className="text-muted-foreground">
                {diag.data.valid ? "Token válido" : "Token inválido ou sem permissão de inspeção"}
                {" · "}
                {diag.data.expiresAt
                  ? `expira em ${new Date(diag.data.expiresAt * 1000).toLocaleDateString("pt-BR")}`
                  : "sem expiração"}
              </p>
              <ul className="mt-1 space-y-1">
                {diag.data.accounts.map((a) => (
                  <li key={a.wabaId}>
                    Conta {a.wabaId}:{" "}
                    {a.numbers.map((n) => n.display).join(", ") || "nenhum número visível"}
                    {" · "}
                    {a.appSubscribed === true
                      ? "app recebe os eventos"
                      : a.appSubscribed === false
                        ? "app NÃO recebe os eventos desta conta"
                        : "assinatura não verificada"}
                    {!diag.data.canSend.includes(a.wabaId) &&
                      diag.data.canSend.length > 0 &&
                      " · sem permissão de envio"}
                    {a.error && <span className="text-destructive"> · {a.error}</span>}
                  </li>
                ))}
                {!diag.data.accounts.length && (
                  <li className="text-muted-foreground">
                    Nenhuma conta do WhatsApp Business visível para este token.
                  </li>
                )}
              </ul>
            </div>
          )}
        </div>
      </details>
      <p className="text-xs text-muted-foreground">Instagram Direct: em breve nesta mesma área.</p>
    </div>
  );
}
