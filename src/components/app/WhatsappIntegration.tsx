import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { connectWhatsapp, whatsappDiagnostics } from "@/lib/whatsapp.functions";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";

export function WhatsappIntegration() {
  const { store, member } = useStore();
  const isOwner = member.role === "owner";
  const qc = useQueryClient();
  const connect = useServerFn(connectWhatsapp);
  const diagnose = useServerFn(whatsappDiagnostics);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState("");
  // Conta da Meta a consultar diretamente (ex.: a conta oficial que ainda não aparece nas permissões do token).
  const [probeInput, setProbeInput] = useState("114339968376746");
  const [probe, setProbe] = useState<string | null>(null);
  const key = ["wa-conn-full", store.id];
  const { data: conn } = useQuery({ queryKey: key, queryFn: async () => (await supabase.from("whatsapp_connections").select("*").eq("store_id", store.id).maybeSingle()).data });
  // Só o dono: o que o token da Meta alcança (contas, números e se o app recebe os eventos).
  const diag = useQuery({ queryKey: ["wa-diag", store.id, probe], enabled: isOwner, retry: false, staleTime: 60_000, queryFn: () => diagnose({ data: { storeId: store.id, ...(probe ? { probeWabaId: probe } : {}) } }) });
  const numbers = (diag.data?.accounts ?? []).flatMap((a) => a.numbers);
  async function run(phoneNumberId?: string) {
    setBusy(true);
    const wabaId = numbers.find((n) => n.id === phoneNumberId)?.wabaId;
    try { await connect({ data: { storeId: store.id, ...(phoneNumberId ? { phoneNumberId } : {}), ...(wabaId ? { wabaId } : {}) } }); toast.success("WhatsApp verificado nesta loja."); setPick(""); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ["wa-conn", store.id] }); qc.invalidateQueries({ queryKey: ["wa-diag", store.id] }); }
  }
  const d = (conn?.details ?? {}) as Record<string, string | boolean>;
  return (
    <div className="space-y-3 rounded-xl border bg-card p-5 text-sm">
      <div className="flex items-center justify-between gap-2"><h3 className="font-semibold">WhatsApp Business (oficial da Meta)</h3>
        {conn ? <Badge variant={conn.last_error ? "destructive" : "secondary"}>{conn.last_error ? "Com erro" : "Conectado"}</Badge> : <Badge variant="outline">Não conectado</Badge>}</div>
      {conn ? (
        <dl className="grid gap-1 sm:grid-cols-2">
          <div><dt className="text-muted-foreground">Número</dt><dd>{conn.display_phone}</dd></div>
          <div><dt className="text-muted-foreground">Nome exibido</dt><dd>{conn.verified_name ?? "—"}</dd></div>
          <div><dt className="text-muted-foreground">Ambiente</dt><dd>{conn.mode === "producao" ? "Pronto para uso real" : "Teste / em ativação na Meta"}</dd></div>
          <div><dt className="text-muted-foreground">Também no app do celular</dt><dd>{d["is_on_biz_app"] ? "Sim (coexistência)" : "Não"}</dd></div>
          <div><dt className="text-muted-foreground">Última verificação</dt><dd>{conn.checked_at ? new Date(conn.checked_at).toLocaleString("pt-BR") : "—"}</dd></div>
          {conn.last_error && <div className="sm:col-span-2 text-destructive">Erro: {conn.last_error}</div>}
        </dl>
      ) : <p className="text-muted-foreground">O número conectado ao MLI Gestão ainda não foi vinculado a esta loja.</p>}
      {isOwner ? (
        <div className="space-y-2">
          {conn && <Button variant="outline" onClick={() => run()} disabled={busy}>{busy ? "Verificando…" : "Verificar estado"}</Button>}
          {!conn && (
            <div className="flex flex-wrap items-center gap-2">
              <Select value={pick} onValueChange={setPick}>
                <SelectTrigger className="w-72"><SelectValue placeholder={diag.isLoading ? "Carregando números da Meta…" : "Escolha o número desta loja"} /></SelectTrigger>
                <SelectContent>
                  {numbers.map((n) => (
                    <SelectItem key={n.id} value={n.id} disabled={n.linkedElsewhere}>
                      {n.display}{n.name ? ` · ${n.name}` : ""}{n.coexistence ? " · app do celular" : ""}{n.linkedElsewhere ? " · já usado em outra loja" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button onClick={() => run(pick)} disabled={busy || !pick}>{busy ? "Vinculando…" : "Vincular WhatsApp a esta loja"}</Button>
            </div>
          )}
          {diag.error && <p className="text-xs text-destructive">Meta: {(diag.error as Error).message}</p>}
          {diag.data && (
            <div className="rounded-lg border p-3 text-xs">
              <p className="font-medium">Acesso do token da Meta</p>
              <p className="text-muted-foreground">
                {diag.data.valid ? "Token válido" : "Token inválido ou sem permissão de inspeção"}
                {" · "}{diag.data.expiresAt ? `expira em ${new Date(diag.data.expiresAt * 1000).toLocaleDateString("pt-BR")}` : "sem expiração"}
              </p>
              <ul className="mt-1 space-y-1">
                {diag.data.accounts.map((a) => (
                  <li key={a.wabaId}>
                    Conta {a.wabaId}{a.source === "consultada" ? " (consulta direta)" : a.source === "configurada" ? " (configurada)" : ""}: {a.numbers.map((n) => n.display).join(", ") || "nenhum número visível"}
                    {" · "}{a.appSubscribed === true ? "app recebe os eventos" : a.appSubscribed === false ? "app NÃO recebe os eventos desta conta" : "assinatura não verificada"}
                    {!diag.data.canSend.includes(a.wabaId) && diag.data.canSend.length > 0 && " · sem permissão de envio"}
                    {a.error && <span className="text-destructive"> · {a.error}</span>}
                  </li>
                ))}
                {!diag.data.accounts.length && <li className="text-muted-foreground">Nenhuma conta do WhatsApp Business visível para este token.</li>}
              </ul>
              <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); const v = probeInput.trim(); if (/^\d{5,25}$/.test(v)) setProbe(v); else toast.error("Informe o ID numérico da conta do WhatsApp Business."); }}>
                <Input className="h-8 w-56" inputMode="numeric" placeholder="ID da conta do WhatsApp Business" value={probeInput} onChange={(e) => setProbeInput(e.target.value)} />
                <Button size="sm" variant="outline" disabled={diag.isFetching}>{diag.isFetching ? "Consultando…" : "Consultar conta pelo ID"}</Button>
              </form>
            </div>
          )}
        </div>
      ) : <p className="text-xs text-muted-foreground">Somente o proprietário gerencia a integração.</p>}
      <p className="text-xs text-muted-foreground">Instagram Direct: em breve nesta mesma área.</p>
    </div>
  );
}
