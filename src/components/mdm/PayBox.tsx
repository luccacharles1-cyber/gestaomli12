import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatBRL } from "@/lib/money";
import type { MdmSubscription } from "@/lib/mdm";
import { mdmPay, mdmPayCheck, mdmPayReset } from "@/lib/mdm-checkout.functions";

/** Pacote aguardando pagamento online: abrir a página do Asaas, conferir ou trocar. O cartão é digitado só no Asaas. */
export function PayBox({ sub, canManage, returned }: { sub: MdmSubscription; canManage: boolean; returned: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const pay = useServerFn(mdmPay);
  const check = useServerFn(mdmPayCheck);
  const reset = useServerFn(mdmPayReset);
  const [busy, setBusy] = useState<"pagar" | "conferir" | "trocar" | null>(null);
  const storeId = sub.store_id;
  const refresh = () => qc.invalidateQueries({ queryKey: ["mdm", storeId] });

  // Consulta o status real no servidor ao abrir; voltando do Asaas, repete por 1 minuto. O endereço de retorno não confirma nada.
  const [waiting, setWaiting] = useState(returned && canManage);
  useEffect(() => {
    if (!canManage) return;
    let left = returned ? 12 : 1, timer: ReturnType<typeof setTimeout> | undefined, off = false;
    const tick = async () => {
      left--;
      const r = await check({ data: { storeId } }).catch(() => null);
      if (off) return;
      if (r?.state === "pago" || r?.state === "revisar") { setWaiting(false); void qc.invalidateQueries({ queryKey: ["mdm", storeId] }); }
      else if (left > 0) timer = setTimeout(tick, 5000);
      else setWaiting(false);
    };
    void tick();
    return () => { off = true; clearTimeout(timer); };
  }, [canManage, check, qc, returned, storeId]);

  async function run(kind: NonNullable<typeof busy>, f: () => Promise<void>) {
    if (busy) return;
    setBusy(kind);
    try { await f(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  }
  const onPay = () => run("pagar", async () => {
    const r = await pay({ data: { storeId } });
    if (r.url) window.location.href = r.url;
    else { toast.success("Pagamento já confirmado."); await refresh(); }
  });
  const onCheck = () => run("conferir", async () => {
    const r = await check({ data: { storeId } });
    if (r.state === "pago") toast.success("Pagamento confirmado. A equipe vai ativar o serviço.");
    else if (r.state === "revisar") toast.info("Pagamento em conferência pela equipe.");
    else toast.info("O Asaas ainda não confirmou este pagamento.");
    await refresh();
  });
  const onReset = () => run("trocar", async () => {
    if (!window.confirm("Cancelar esta página de pagamento e escolher outro pacote ou outra forma de pagamento?")) return;
    await reset({ data: { storeId } });
    await refresh();
    navigate({ to: "/app/mdm/planos" });
  });

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-gold/40 p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
      <div>
        {waiting && <p className="mb-1 flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin text-gold" />Conferindo o pagamento no Asaas…</p>}
        <p className="font-medium">Falta pagar {formatBRL(sub.monthly_price)} no {sub.pay_method === "cartao" ? "cartão" : "Pix"}</p>
        <p className="text-muted-foreground">O pagamento é feito na página do Asaas. {canManage ? "É um pagamento único, sem débito automático. Os dados do cartão nunca passam por este sistema." : "Só o proprietário ou quem gerencia a equipe pode pagar."}</p>
      </div>
      {canManage && (
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button size="sm" className="bg-gold text-gold-foreground hover:bg-gold/90" disabled={!!busy} onClick={onPay}>{busy === "pagar" && <Loader2 className="h-4 w-4 animate-spin" />}Pagar agora</Button>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={onCheck}>{busy === "conferir" ? "Conferindo…" : "Já paguei"}</Button>
          <Button size="sm" variant="ghost" disabled={!!busy} onClick={onReset}>Trocar pacote ou forma</Button>
        </div>
      )}
    </div>
  );
}
