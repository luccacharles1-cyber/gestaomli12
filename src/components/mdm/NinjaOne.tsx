import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CheckCircle2, Loader2, MonitorSmartphone, RefreshCw, Wifi, WifiOff } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/format";
import { ninjaDevicesList, ninjaLinkOrganization, ninjaOrganizationsList, ninjaStatus } from "@/lib/ninjaone.functions";
import { Panel } from "./sections";

// NinjaOne (somente leitura). Tudo passa por funções de servidor: o navegador nunca vê credenciais nem token,
// e o banco confere a cortesia do MDM nesta loja antes de qualquer consulta.

type Org = { id: number; name: string; description: string | null };

const NODE_CLASS: Record<string, string> = {
  APPLE_IOS: "iPhone (iOS)", APPLE_IPADOS: "iPad (iPadOS)", ANDROID: "Android", MAC: "Mac", MAC_SERVER: "Mac (servidor)",
  WINDOWS_WORKSTATION: "Windows", WINDOWS_SERVER: "Windows Server", LINUX_WORKSTATION: "Linux", LINUX_SERVER: "Linux (servidor)",
  CHROMEOS: "ChromeOS", AOSP: "Android (AOSP)",
};
const APPROVAL: Record<string, string> = { PENDING: "Aguardando aprovação", STAGED: "Preparado", APPROVED: "Aprovado", DECOMMISSIONED: "Desativado" };

export function NinjaOnePanel({ storeId }: { storeId: string }) {
  const qc = useQueryClient();
  const getStatus = useServerFn(ninjaStatus);
  const listOrgs = useServerFn(ninjaOrganizationsList);
  const link = useServerFn(ninjaLinkOrganization);
  const status = useQuery({ queryKey: ["ninjaone", storeId, "status"], queryFn: () => getStatus({ data: { storeId } }) });
  const [orgs, setOrgs] = useState<Org[] | null>(null);
  const [choice, setChoice] = useState<number | null>(null);
  const [busy, setBusy] = useState<"test" | "link" | null>(null);
  const [changing, setChanging] = useState(false);

  const test = async () => {
    setBusy("test");
    try {
      const r = await listOrgs({ data: { storeId } });
      setOrgs(r.organizations);
      setChoice(null);
      toast.success(`Conexão com a NinjaOne validada: ${r.organizations.length} organização(ões).`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    if (choice === null) return;
    setBusy("link");
    try {
      const r = await link({ data: { storeId, organizationId: choice } });
      toast.success(`Organização "${r.organization_name}" vinculada à loja.`);
      setOrgs(null);
      setChanging(false);
      await qc.invalidateQueries({ queryKey: ["ninjaone", storeId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (status.isLoading) return <Panel title="NinjaOne"><div className="grid place-items-center p-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div></Panel>;
  if (status.error || !status.data) return <Panel title="NinjaOne"><p className="p-4 text-sm text-destructive">{(status.error as Error | null)?.message ?? "Não foi possível carregar."}</p></Panel>;
  const s = status.data;

  return (
    <div className="space-y-4">
      <Panel title="NinjaOne (somente leitura)">
        <div className="space-y-3 p-4 text-sm">
          {!s.configured ? (
            <p className="text-muted-foreground">
              {s.configError ?? "Credenciais ainda não cadastradas no servidor (NINJAONE_BASE_URL, NINJAONE_CLIENT_ID e NINJAONE_CLIENT_SECRET)."}
            </p>
          ) : (
            <>
              {s.link && !changing ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                    Organização vinculada: <span className="font-medium">{s.link.organization_name}</span>
                    <span className="text-xs text-muted-foreground">(ID {s.link.organization_id}, desde {formatDateTime(s.link.linked_at)})</span>
                  </p>
                  <Button size="sm" variant="outline" onClick={() => setChanging(true)}>Trocar organização</Button>
                </div>
              ) : (
                <>
                  <p className="text-muted-foreground">
                    Valide a conexão para listar as organizações da sua conta NinjaOne e escolha qual será vinculada a esta loja.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={test} disabled={busy !== null}>
                      {busy === "test" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}Validar conexão e listar organizações
                    </Button>
                    {s.link && <Button size="sm" variant="ghost" onClick={() => { setChanging(false); setOrgs(null); }}>Cancelar</Button>}
                  </div>
                  {orgs && (orgs.length === 0 ? (
                    <p className="text-muted-foreground">Nenhuma organização disponível para estas credenciais.</p>
                  ) : (
                    <fieldset className="space-y-2">
                      <legend className="mb-1 text-xs font-medium text-muted-foreground">Escolha a organização desta loja</legend>
                      <div className="max-h-64 divide-y overflow-y-auto rounded-md border">
                        {orgs.map((o) => (
                          <label key={o.id} className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-muted/50">
                            <input type="radio" name="ninja-org" className="mt-1" checked={choice === o.id} onChange={() => setChoice(o.id)} />
                            <span>
                              <span className="font-medium">{o.name}</span> <span className="text-xs text-muted-foreground">ID {o.id}</span>
                              {o.description && <span className="block text-xs text-muted-foreground">{o.description}</span>}
                            </span>
                          </label>
                        ))}
                      </div>
                      <Button size="sm" className="bg-gold text-gold-foreground hover:bg-gold/90" onClick={save} disabled={choice === null || busy !== null}>
                        {busy === "link" && <Loader2 className="h-4 w-4 animate-spin" />}Vincular organização escolhida
                      </Button>
                    </fieldset>
                  ))}
                </>
              )}
              <p className="text-xs text-muted-foreground">Nenhum comando (bloqueio, apagamento ou alteração) é enviado aos dispositivos nesta versão.</p>
            </>
          )}
        </div>
      </Panel>
      {s.configured && s.link && !changing && <NinjaDevices storeId={storeId} organizationId={s.link.organization_id} />}
    </div>
  );
}

function NinjaDevices({ storeId, organizationId }: { storeId: string; organizationId: number }) {
  const list = useServerFn(ninjaDevicesList);
  const q = useQuery({
    queryKey: ["ninjaone", storeId, "devices", organizationId],
    queryFn: () => list({ data: { storeId } }),
    staleTime: 60_000,
    retry: false,
  });
  return (
    <Panel
      title={`Dispositivos na NinjaOne${q.data ? ` (${q.data.devices.length})` : ""}`}
      action={<Button size="sm" variant="outline" onClick={() => q.refetch()} disabled={q.isFetching}>{q.isFetching ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}Atualizar</Button>}
    >
      {q.isLoading ? (
        <div className="grid place-items-center p-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : q.error ? (
        <p className="p-4 text-sm text-destructive">{(q.error as Error).message}</p>
      ) : !q.data || q.data.devices.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">Nenhum dispositivo nesta organização da NinjaOne.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b text-left text-xs text-muted-foreground">
              <tr><th className="px-4 py-2 font-medium">Dispositivo</th><th className="px-4 py-2 font-medium">Tipo</th><th className="px-4 py-2 font-medium">Situação</th><th className="px-4 py-2 font-medium">Último contato</th></tr>
            </thead>
            <tbody className="divide-y">
              {q.data.devices.map((d) => (
                <tr key={d.id}>
                  <td className="px-4 py-2">
                    <span className="flex items-center gap-2 font-medium"><MonitorSmartphone className="h-4 w-4 shrink-0 text-muted-foreground" />{d.name}</span>
                    {d.systemName && d.systemName !== d.name && <span className="block pl-6 text-xs text-muted-foreground">{d.systemName}</span>}
                  </td>
                  <td className="px-4 py-2">{d.nodeClass ? NODE_CLASS[d.nodeClass] ?? d.nodeClass : "—"}</td>
                  <td className="px-4 py-2">
                    <span className="flex flex-wrap items-center gap-1.5">
                      {d.offline === null ? "—" : d.offline ? <><WifiOff className="h-3.5 w-3.5 text-muted-foreground" />Offline</> : <><Wifi className="h-3.5 w-3.5 text-emerald-500" />Online</>}
                      {d.approvalStatus && d.approvalStatus !== "APPROVED" && <Badge variant="outline" className="font-normal">{APPROVAL[d.approvalStatus] ?? d.approvalStatus}</Badge>}
                    </span>
                  </td>
                  <td className="px-4 py-2 tabular-nums">{d.lastContact ? formatDateTime(d.lastContact) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="px-4 py-2 text-xs text-muted-foreground">Lido da NinjaOne em {formatDateTime(q.data.fetchedAt)}.</p>
        </div>
      )}
    </Panel>
  );
}
