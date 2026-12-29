import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  currentSupport,
  existingSubscription,
  forgetThisDevice,
  markSessionUser,
  permissionState,
  nativeRegister,
  rememberDeviceOwner,
  subscribeThisDevice,
} from "@/lib/push-client";
import { isNativeApp, nativePlatform } from "@/lib/native-app";
import {
  pushRegisterNative,
  pushConfig,
  pushDeviceStatus,
  pushSendTest,
  pushSubscribe,
  pushUnsubscribe,
  salePushPrefs,
  saveSalePushPrefs,
} from "@/lib/sale-push.functions";

type DeviceState =
  | { kind: "carregando" }
  | { kind: "sem_suporte"; reason: "ios_instalar" | "ios_antigo" | "sem_suporte" | "sem_https" }
  | { kind: "negada" }
  | { kind: "inativo" }
  | { kind: "ativo"; lastAcceptedAt: string | null }
  | { kind: "desativado"; reason: string };

const SUPPORT_TEXT: Record<"ios_antigo" | "sem_suporte" | "sem_https", string> = {
  ios_antigo:
    "Este iPhone precisa do iOS 16.4 ou mais novo para receber notificações. Atualize o sistema em Ajustes → Geral → Atualização de Software.",
  sem_suporte:
    "Este navegador não permite notificações do Gestão. No Android, use o Chrome; no computador, Chrome, Edge, Firefox ou Safari.",
  sem_https: "As notificações só funcionam no endereço publicado do Gestão (https).",
};

/** "Notificações de vendas": ativa este aparelho de verdade (permissão + inscrição + cadastro no servidor). */
export function SalePushSettings({ storeId, userId }: { storeId: string; userId: string }) {
  const qc = useQueryClient();
  const cfgFn = useServerFn(pushConfig);
  const subFn = useServerFn(pushSubscribe);
  const unsubFn = useServerFn(pushUnsubscribe);
  const statusFn = useServerFn(pushDeviceStatus);
  const nativeFn = useServerFn(pushRegisterNative);
  const testFn = useServerFn(pushSendTest);
  const prefsFn = useServerFn(salePushPrefs);
  const savePrefsFn = useServerFn(saveSalePushPrefs);
  const [device, setDevice] = useState<DeviceState>({ kind: "carregando" });
  const [busy, setBusy] = useState<null | "ativar" | "desativar" | "teste" | "prefs">(null);

  const cfgQuery = useQuery({
    queryKey: ["push-config"],
    queryFn: () => cfgFn(),
    staleTime: 5 * 60_000,
  });
  // "Configurado" depende do tipo de aparelho: Web Push (navegador), APNs (app iPhone) ou FCM (app Android).
  const platform = nativePlatform();
  const cfg = {
    data: cfgQuery.data && {
      ...cfgQuery.data,
      configured: platform === "ios" ? cfgQuery.data.ios : platform === "android" ? cfgQuery.data.android : cfgQuery.data.configured,
    },
  };
  const prefsKey = ["sale-push-prefs", storeId, userId];
  const prefs = useQuery({ queryKey: prefsKey, queryFn: () => prefsFn({ data: { storeId } }) });

  async function refreshDevice() {
    const support = currentSupport();
    if (!support.ok) return setDevice({ kind: "sem_suporte", reason: support.reason });
    const perm = await permissionState().catch(() => "indisponivel" as const);
    if (perm === "denied") return setDevice({ kind: "negada" });
    const sub = await existingSubscription().catch(() => null);
    if (!sub || perm !== "granted") return setDevice({ kind: "inativo" });
    try {
      const st = await statusFn({ data: { endpoint: sub.endpoint } });
      if (st.state === "ativo") setDevice({ kind: "ativo", lastAcceptedAt: st.lastAcceptedAt });
      else if (st.state === "desativado") setDevice({ kind: "desativado", reason: st.reason });
      else setDevice({ kind: "inativo" });
    } catch {
      setDevice({ kind: "inativo" });
    }
  }
  useEffect(() => {
    void refreshDevice();
  }, [userId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function activate() {
    if (isNativeApp()) {
      setBusy("ativar");
      try {
        const r = await nativeRegister((platform, token) => nativeFn({ data: { platform, token, label: platform === "ios" ? "iPhone (app)" : "Android (app)" } }), { ask: true });
        if (!r.ok) {
          if (r.reason === "negada") setDevice({ kind: "negada" });
          else toast.error(r.reason === "fechada" ? "A permissão não foi concedida. Toque em “Ativar neste celular” de novo e escolha Permitir." : "Não foi possível ativar neste aparelho. Tente de novo.");
          return;
        }
        rememberDeviceOwner(userId);
        toast.success("Notificações ativadas neste aparelho.");
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Não foi possível ativar.");
      } finally {
        setBusy(null);
        await refreshDevice();
      }
      return;
    }
    const key = cfg.data?.publicKey;
    if (!key) {
      toast.error("O envio de notificações ainda não foi configurado no servidor.");
      return;
    }
    setBusy("ativar");
    try {
      const r = await subscribeThisDevice(key);
      if (!r.ok) {
        if (r.reason === "negada") setDevice({ kind: "negada" });
        else
          toast.error(
            r.reason === "fechada"
              ? "A permissão não foi concedida. Toque em “Ativar neste celular” de novo e escolha Permitir."
              : "Não foi possível ativar neste aparelho. Tente de novo.",
          );
        return;
      }
      await subFn({ data: r.sub });
      rememberDeviceOwner(userId);
      await markSessionUser(userId);
      toast.success("Notificações ativadas neste aparelho.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Não foi possível ativar.");
    } finally {
      setBusy(null);
      await refreshDevice();
    }
  }

  async function deactivate() {
    setBusy("desativar");
    try {
      await forgetThisDevice((endpoint) => unsubFn({ data: { endpoint } }));
      await markSessionUser(userId);
      toast.success("Notificações desativadas neste aparelho.");
    } finally {
      setBusy(null);
      await refreshDevice();
    }
  }

  async function test() {
    const sub = await existingSubscription().catch(() => null);
    if (!sub) {
      await refreshDevice();
      return;
    }
    setBusy("teste");
    try {
      const r = await testFn({ data: { endpoint: sub.endpoint } });
      if (r.outcome === "aceita")
        toast.success(
          "Teste enviado. O serviço de push aceitou; a notificação deve aparecer em instantes.",
        );
      else if (r.outcome === "inscricao_invalida")
        toast.error("A inscrição deste aparelho expirou. Ative de novo.");
      else
        toast.error(
          "O serviço de push não aceitou o teste agora. Tente de novo em alguns minutos.",
        );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Não foi possível enviar o teste.");
    } finally {
      setBusy(null);
      await refreshDevice();
    }
  }

  async function savePrefs(next: { scope: "todas" | "proprias" | "nenhuma"; hideAmount: boolean }) {
    setBusy("prefs");
    try {
      const r = await savePrefsFn({ data: { storeId, ...next } });
      qc.setQueryData(prefsKey, r);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Não foi possível salvar.");
    } finally {
      setBusy(null);
    }
  }

  const badge =
    device.kind === "ativo" ? (
      <Badge variant="secondary">Ativo neste aparelho</Badge>
    ) : device.kind === "carregando" ? (
      <Badge variant="outline">Verificando…</Badge>
    ) : device.kind === "negada" ? (
      <Badge variant="destructive">Bloqueado no aparelho</Badge>
    ) : (
      <Badge variant="outline">Desativado neste aparelho</Badge>
    );

  return (
    <div className="space-y-4 rounded-xl border bg-card p-5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Notificações de vendas</h3>
        {badge}
      </div>
      <p className="text-muted-foreground">
        Receba um aviso no celular quando uma venda for confirmada. Só o valor aparece na tela
        bloqueada, nunca dados do cliente. O sino no topo do Gestão mostra as mesmas vendas mesmo
        sem notificações ativadas.
      </p>

      {cfg.data && !cfg.data.configured && (
        <p className="rounded-md bg-muted p-3">
          O envio de notificações ainda não foi configurado no servidor do Gestão.
        </p>
      )}

      {device.kind === "sem_suporte" && device.reason === "ios_instalar" && (
        <div className="space-y-1 rounded-md bg-muted p-3">
          <p className="font-medium">No iPhone, instale o Gestão na Tela de Início primeiro</p>
          <ol className="list-decimal space-y-0.5 pl-5">
            <li>Abra o Gestão no Safari.</li>
            <li>
              Toque em Compartilhar (quadrado com seta) e depois em “Adicionar à Tela de Início”.
            </li>
            <li>Abra o Gestão pelo ícone criado e volte aqui para ativar.</li>
          </ol>
          <p className="text-xs text-muted-foreground">Exige iOS 16.4 ou mais novo.</p>
        </div>
      )}
      {device.kind === "sem_suporte" && device.reason !== "ios_instalar" && (
        <p className="rounded-md bg-muted p-3">{SUPPORT_TEXT[device.reason]}</p>
      )}
      {device.kind === "negada" && (
        <p className="rounded-md bg-muted p-3">
          As notificações do Gestão estão bloqueadas neste aparelho. Para liberar: no Android, toque
          no cadeado ao lado do endereço (ou em Configurações → Apps → Chrome → Notificações); no
          iPhone, Ajustes → Notificações → MLI Gestão. Depois volte aqui e toque em “Ativar neste
          celular”.
        </p>
      )}
      {device.kind === "desativado" && (
        <p className="rounded-md bg-muted p-3">
          Este aparelho parou de aceitar notificações ({device.reason}). Ative de novo.
        </p>
      )}
      {device.kind === "ativo" && device.lastAcceptedAt && (
        <p className="text-xs text-muted-foreground">
          Última notificação aceita pelo serviço de push:{" "}
          {new Date(device.lastAcceptedAt).toLocaleString("pt-BR")}. Isso não confirma que ela foi
          vista.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {device.kind === "ativo" ? (
          <>
            <Button size="sm" onClick={test} disabled={busy !== null}>
              {busy === "teste" ? "Enviando…" : "Enviar notificação de teste"}
            </Button>
            <Button size="sm" variant="outline" onClick={deactivate} disabled={busy !== null}>
              {busy === "desativar" ? "Desativando…" : "Desativar neste celular"}
            </Button>
          </>
        ) : (
          (device.kind === "inativo" ||
            device.kind === "desativado" ||
            device.kind === "negada") && (
            <Button size="sm" onClick={activate} disabled={busy !== null || !cfg.data?.configured}>
              {busy === "ativar" ? "Ativando…" : "Ativar neste celular"}
            </Button>
          )
        )}
      </div>

      {prefs.data && (
        <div className="space-y-3 border-t pt-4">
          <div className="space-y-2">
            <p className="font-medium">Quais vendas avisar</p>
            <RadioGroup
              value={prefs.data.scope}
              onValueChange={(v) =>
                savePrefs({
                  scope: v as "todas" | "proprias" | "nenhuma",
                  hideAmount: prefs.data!.hide_amount,
                })
              }
              disabled={busy === "prefs"}
            >
              {prefs.data.can_all && (
                <div className="flex items-center gap-2">
                  <RadioGroupItem value="todas" id="np-todas" />
                  <Label htmlFor="np-todas">Todas as vendas da loja</Label>
                </div>
              )}
              <div className="flex items-center gap-2">
                <RadioGroupItem value="proprias" id="np-proprias" />
                <Label htmlFor="np-proprias">Só as minhas vendas</Label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem value="nenhuma" id="np-nenhuma" />
                <Label htmlFor="np-nenhuma">Nenhuma</Label>
              </div>
            </RadioGroup>
            {!prefs.data.can_all && (
              <p className="text-xs text-muted-foreground">
                O perfil Vendedor recebe só as próprias vendas.
              </p>
            )}
          </div>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="np-hide">Ocultar o valor da venda na notificação</Label>
            <Switch
              id="np-hide"
              checked={prefs.data.hide_amount}
              disabled={busy === "prefs"}
              onCheckedChange={(v) => savePrefs({ scope: prefs.data!.scope, hideAmount: v })}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Estas escolhas valem para todos os seus aparelhos nesta loja. A entrega depende do
            serviço de push do aparelho e não é garantida; o som segue as configurações do celular.
          </p>
        </div>
      )}
    </div>
  );
}
