import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatBRL } from "@/lib/money";
import type { MdmSubscription } from "@/lib/mdm";
import { mdmPay, mdmPayCheck, mdmPayReset, mdmSetupRetry, type CheckoutStatus, type SetupStatus } from "@/lib/mdm-checkout.functions";

type Check = { state: string; checkout: { status: CheckoutStatus; expiresAt: string | null } | null; setup: SetupStatus };
const until = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/** O que a última página de pagamento diz ao cliente. Só a leitura no Asaas (servidor) muda isso; a volta da página não confirma nada. */
function checkoutText(c: Check["checkout"]): string | null {
  if (!c) return null;
  switch (c.status) {
    case "aberto": return c.expiresAt ? `Página de pagamento aberta até ${until(c.expiresAt)}.` : "Página de pagamento aberta.";
    case "expirado": return "A página de pagamento venceu sem pagamento. Nada foi cobrado: clique em Pagar agora para gerar outra.";
    case "cancelado": return "A página de pagamento foi cancelada. Nada foi cobrado: clique em Pagar agora para gerar outra.";
    case "falhou": return "A última tentativa de abrir o pagamento não deu certo. Nada foi cobrado: clique em Pagar agora para tentar de novo.";
    case "revisar": return "Pagamento em conferência pela equipe. Aguarde antes de pagar de novo.";
    case "estornado": return "O pagamento foi estornado. Fale com a equipe.";
    default: return null;
  }
}

/** Pacote aguardando pagamento online: abrir a página do Asaas, conferir ou trocar. O cartão é digitado só no Asaas. */
export function PayBox({ sub, canManage, returned }: { sub: MdmSubscription; canManage: boolean; returned: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const pay = useServerFn(mdmPay);
  const check = useServerFn(mdmPayCheck);
  const reset = useServerFn(mdmPayReset);
  const [busy, setBusy] = useState<"pagar" | "conferir" | "trocar" | null>(null);
  const [info, setInfo] = useState<Check | null>(null);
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
      if (r) setInfo(r);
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
    if (r.url) {
      window.location.href = r.url;
      await new Promise((r) => setTimeout(r, 15_000)); // mantém o botão travado enquanto a página do Asaas abre
    } else { toast.success("Pagamento já confirmado."); await refresh(); }
  });
  const onCheck = () => run("conferir", async () => {
    const r = await check({ data: { storeId } });
    setInfo(r);
    if (r.state === "pago") toast.success("Pagamento confirmado. Configurando o MDM.");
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

  const status = checkoutText(info?.checkout ?? null);
  const awaiting = returned && info?.checkout?.status === "aberto";
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-gold/40 p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
      <div>
        {(waiting || awaiting) && <p className="mb-1 flex items-center gap-2 font-medium">{waiting && <Loader2 className="h-4 w-4 animate-spin text-gold" />}Aguardando confirmação do pagamento</p>}
        <p className="font-medium">Falta pagar {formatBRL(sub.monthly_price)} no {sub.pay_method === "cartao" ? "cartão" : "Pix"}</p>
        {status && <p className="mt-1">{status}</p>}
        <p className="text-muted-foreground">O pagamento é feito na página do Asaas. {canManage ? "É um pagamento único, sem débito automático. Os dados do cartão nunca passam por este sistema." : "Só o proprietário ou quem gerencia a equipe pode pagar."}</p>
      </div>
      {canManage && (
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button size="sm" className="bg-gold text-gold-foreground hover:bg-gold/90" disabled={!!busy} onClick={onPay}>{busy === "pagar" && <Loader2 className="h-4 w-4 animate-spin" />}{busy === "pagar" ? "Gerando o pagamento…" : "Pagar agora"}</Button>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={onCheck}>{busy === "conferir" ? "Conferindo…" : "Já paguei"}</Button>
          <Button size="sm" variant="ghost" disabled={!!busy} onClick={onReset}>Trocar pacote ou forma</Button>
        </div>
      )}
    </div>
  );
}

/** Pagamento confirmado: a configuração do MDM (organização da loja na NinjaOne) roda no servidor. Aqui só acompanha e permite repetir. */
export function SetupBox({ sub, canManage }: { sub: MdmSubscription; canManage: boolean }) {
  const qc = useQueryClient();
  const retry = useServerFn(mdmSetupRetry);
  const check = useServerFn(mdmPayCheck);
  const [setup, setSetup] = useState<SetupStatus>("configurando");
  const [busy, setBusy] = useState(false);
  const storeId = sub.store_id;

  // Confere por 2 minutos depois de abrir: a ativação costuma terminar logo após a confirmação do pagamento.
  useEffect(() => {
    if (!canManage) return;
    let left = 12, timer: ReturnType<typeof setTimeout> | undefined, off = false;
    const tick = async () => {
      left--;
      const r = await check({ data: { storeId } }).catch(() => null);
      if (off) return;
      if (r?.setup) setSetup(r.setup);
      if (r?.setup === "ativa") { toast.success("MDM ativo."); void qc.invalidateQueries({ queryKey: ["mdm", storeId] }); }
      else if (left > 0 && r?.setup !== "falha") timer = setTimeout(tick, 10_000);
    };
    void tick();
    return () => { off = true; clearTimeout(timer); };
  }, [canManage, check, qc, storeId]);

  async function onRetry() {
    if (busy) return;
    setBusy(true);
    try {
      const r = await retry({ data: { storeId } });
      setSetup(r.setup);
      if (r.setup === "ativa") { toast.success("MDM ativo."); await qc.invalidateQueries({ queryKey: ["mdm", storeId] }); }
      else if (r.result === "em_andamento") toast.info("A configuração já está em andamento. Aguarde um instante.");
      else if (r.setup === "falha") toast.error("A configuração ainda não terminou. A equipe foi avisada e o sistema tenta de novo sozinho.");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-gold/40 p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="flex items-center gap-2 font-medium">{setup !== "falha" && <Loader2 className="h-4 w-4 animate-spin text-gold" />}Pagamento confirmado — configuração do MDM em andamento</p>
        <p className="text-muted-foreground">
          {setup === "falha"
            ? "A configuração não terminou na primeira tentativa. Nada será cobrado de novo: o sistema repete sozinho a cada 10 minutos, e você pode tentar agora."
            : "Estamos preparando o MDM da sua loja. Nenhuma nova cobrança é feita; esta tela avisa quando o MDM estiver ativo."}
        </p>
      </div>
      {canManage && setup === "falha" && (
        <Button size="sm" variant="outline" className="shrink-0" disabled={busy} onClick={onRetry}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}{busy ? "Tentando…" : "Tentar de novo"}</Button>
      )}
    </div>
  );
}
