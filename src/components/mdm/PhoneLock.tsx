import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, Lock, LockOpen } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ninjaPhoneLock } from "@/lib/ninjaone.functions";
import { formatDateTime } from "@/lib/format";

// Bloquear/desbloquear um iPhone (0070): troca a política dele na NinjaOne. Sempre pedido por uma pessoa, com motivo.
// "Enviado" = a NinjaOne aceitou; o iPhone só muda quando se comunicar com ela.

type Action = "bloquear" | "desbloquear";
export type PhoneCommand = { id: string; command: string; status: string; requested_at: string; status_at: string | null; result_note: string | null; reason?: string | null };

const COMMAND: Record<string, string> = { bloquear: "Bloqueio", desbloquear: "Desbloqueio" };
const STATUS: Record<string, string> = { solicitado: "em andamento", enviado: "aceito pela NinjaOne", confirmado: "confirmado", falhou: "não concluído", cancelado: "cancelado" };

export function PhoneLock({ phoneId, serial, canRemote, commands, onDone }: {
  phoneId: string; serial: string | null; canRemote: boolean; commands: PhoneCommand[]; onDone: () => Promise<unknown>;
}) {
  const send = useServerFn(ninjaPhoneLock);
  const [ask, setAsk] = useState<{ action: Action; token: string } | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const last = commands.find((c) => c.status === "enviado" && c.command in COMMAND);
  const open = (action: Action) => { setReason(""); setAsk({ action, token: crypto.randomUUID() }); };

  const confirm = async () => {
    if (!ask) return;
    setBusy(true);
    try {
      await send({ data: { phoneId, action: ask.action, reason: reason.trim(), clientToken: ask.token } });
      toast.success(`${COMMAND[ask.action]} aceito pela NinjaOne. O iPhone muda quando se comunicar com ela.`);
      setAsk(null);
    } catch (e) {
      toast.error((e as Error).message);
      setAsk({ ...ask, token: crypto.randomUUID() }); // nova tentativa = novo pedido no histórico
    } finally {
      await onDone();
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <p>{last ? <><b>{last.command === "bloquear" ? "Bloqueio enviado" : "Desbloqueio enviado"}</b> em {formatDateTime(last.status_at ?? last.requested_at)}.</> : "Nenhum bloqueio enviado para este iPhone."}</p>
      <p className="text-xs text-muted-foreground">O bloqueio troca a política do iPhone na NinjaOne e deixa abrir só Telefone e Ajustes. Nunca acontece sozinho por atraso ou cancelamento, e nada é apagado.</p>
      {!canRemote ? <p className="text-muted-foreground">Sua permissão não inclui ações remotas.</p>
        : !serial ? <p className="text-muted-foreground">Cadastre o número de série para usar: é por ele que o aparelho é conferido na NinjaOne.</p>
        : ask ? (
          <div className="space-y-2 rounded-lg border p-3">
            <Label htmlFor="lock-reason">{ask.action === "bloquear" ? "Motivo do bloqueio" : "Motivo do desbloqueio"}</Label>
            <Textarea id="lock-reason" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} />
            {ask.action === "bloquear" && <p className="text-xs text-gold">O cliente perde o acesso aos outros apps, inclusive WhatsApp e banco. Bloquear por atraso já foi considerado abusivo pela Justiça em alguns casos: confirme com o seu advogado antes.</p>}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant={ask.action === "bloquear" ? "destructive" : "default"} disabled={busy || reason.trim().length < 5} onClick={confirm}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}{ask.action === "bloquear" ? "Confirmar bloqueio" : "Confirmar desbloqueio"}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsk(null)}>Cancelar</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => open("bloquear")}><Lock className="h-4 w-4" />Bloquear</Button>
            <Button size="sm" variant="outline" onClick={() => open("desbloquear")}><LockOpen className="h-4 w-4" />Desbloquear</Button>
          </div>
        )}
      {commands.length > 0 && (
        <ul className="divide-y">{commands.map((c) => (
          <li key={c.id} className="py-1.5">
            {COMMAND[c.command] ?? c.command} · <b>{STATUS[c.status] ?? c.status}</b> · pedido em {formatDateTime(c.requested_at)}
            {c.reason && <span className="block text-xs text-muted-foreground">Motivo: {c.reason}</span>}
            {c.result_note && <span className="block text-xs text-muted-foreground">{c.result_note}</span>}
          </li>
        ))}</ul>
      )}
    </div>
  );
}
