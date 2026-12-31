import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateTime } from "@/lib/format";
import { mdmAsaasSetup, mdmAsaasStatus } from "@/lib/mdm-checkout.functions";

/** Conta do Asaas que recebe os pacotes do MDM. A chave fica só no servidor; aqui se testa, liga e desliga. */
export function MdmAsaas() {
  const qc = useQueryClient();
  const status = useServerFn(mdmAsaasStatus);
  const setup = useServerFn(mdmAsaasSetup);
  const { data: s, error } = useQuery({ queryKey: ["mdm-asaas"], queryFn: () => status() });
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(active: boolean) {
    if (busy) return;
    if (!active && !window.confirm("Desligar o pagamento online dos pacotes? As próximas contratações voltam ao atendimento manual. Páginas já abertas continuam valendo.")) return;
    setBusy(true);
    try {
      await setup({ data: { active, ...(active ? { email } : {}) } });
      toast.success(active ? "Asaas conectado. O pagamento online está ligado." : "Pagamento online desligado.");
      await Promise.all([qc.invalidateQueries({ queryKey: ["mdm-asaas"] }), qc.invalidateQueries({ queryKey: ["mdm-server"] })]);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-3 rounded-xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold">Asaas: pagamento dos pacotes</p>
        {s && <Badge variant={s.active ? "secondary" : "outline"}>{s.active ? (s.environment === "sandbox" ? "Ligado (testes)" : "Ligado") : "Desligado"}</Badge>}
      </div>
      {error ? <p className="text-destructive">{(error as Error).message}</p> : !s ? <p className="text-muted-foreground">Carregando…</p> : (
        <>
          <p className="text-muted-foreground">Cada pacote abre uma página do Asaas com o valor exato, no Pix ou no cartão. Com o pagamento confirmado pelo Asaas, o sistema cria (ou reaproveita) a organização exclusiva da loja na NinjaOne e ativa o MDM; a organização da cortesia nunca é usada.</p>
          {s.lastFailure && (
            <p className="rounded-lg border border-destructive/40 p-3">
              A última página de pagamento não abriu ({formatDateTime(s.lastFailure.at)}). Motivo informado pelo Asaas: <b>{s.lastFailure.note ?? "não informado"}</b>. Os clientes veem só que devem tentar de novo; corrija na conta do Asaas.
            </p>
          )}
          {!s.ninjaReady && <p className="rounded-lg border border-gold/40 p-3">NinjaOne não configurada no servidor (NINJAONE_BASE_URL, NINJAONE_CLIENT_ID, NINJAONE_CLIENT_SECRET): pacotes pagos ficam em "configuração em andamento".</p>}
          {s.setupFailures.length > 0 && (
            <div className="rounded-lg border border-destructive/40 p-3">
              <p className="font-medium">{s.setupFailures.length} pacote(s) pago(s) com a configuração do MDM parada. O sistema tenta de novo a cada 10 minutos.</p>
              <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">
                {s.setupFailures.map((f) => <li key={f.store_id}>Loja {f.store_id.slice(0, 8)} · {formatDateTime(f.updated_at)} · {f.last_error ?? "sem detalhe"}</li>)}
              </ul>
            </div>
          )}
          {s.problem && <p className="rounded-lg border border-destructive/40 p-3">{s.problem}</p>}
          {s.keyChanged && !s.problem && <p className="rounded-lg border border-gold/40 p-3">A chave mudou desde a última conexão. Teste e ligue de novo.</p>}
          {s.environment === "sandbox" && <p className="rounded-lg border border-gold/40 p-3">Chave de testes: nenhum dinheiro real é cobrado. {s.sandboxStore ? "Só a loja de teste definida no servidor vê o pagamento online." : "Defina MDM_ASAAS_SANDBOX_STORE_ID no servidor para liberar uma loja de teste."}</p>}
          {s.active ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p>Conta: <b>{s.holder ?? "—"}</b>{s.testedAt ? ` · conferida em ${formatDateTime(s.testedAt)}` : ""}</p>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => save(false)}>Desligar</Button>
            </div>
          ) : !s.problem && (
            <form className="flex flex-wrap items-end gap-2" onSubmit={(e: FormEvent) => { e.preventDefault(); void save(true); }}>
              <div className="min-w-56 flex-1 space-y-1">
                <Label htmlFor="mdm-asaas-email">E-mail para o Asaas avisar se os avisos de pagamento falharem</Label>
                <Input id="mdm-asaas-email" type="email" required maxLength={160} value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <Button disabled={busy}>{busy ? "Conectando…" : "Testar e ligar"}</Button>
            </form>
          )}
        </>
      )}
    </div>
  );
}
