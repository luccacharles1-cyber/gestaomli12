import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, Copy, Gift, KeyRound, MessageCircle } from "lucide-react";
import { useStore } from "@/lib/store-context";
import { rpc } from "@/components/mdm/shared";
import { LoadError, RewardBadge } from "@/components/referral/shared";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate } from "@/lib/format";
import { isRestrictedPreview } from "@/lib/invite-link";
import { REFERRAL_LABEL, referralLink, whatsappShareUrl, type ReferralStatus, type RewardStatus } from "@/lib/referral";

export const Route = createFileRoute("/_authenticated/app/indique-e-ganhe")({ component: IndiqueEGanhe });

type Row = { id: string; name: string; created_at: string; status: ReferralStatus; reward_status: RewardStatus | null; granted_at: string | null };
type Overview = { code: string; enabled: boolean; registered: number; paid: number; granted: number; waiting: number; referrals: Row[] };

const STEPS = [
  { title: "Compartilhe seu link", text: "Envie para lojas que ainda não usam o Gestão MLI." },
  { title: "A loja se cadastra e paga", text: "Vale a primeira mensalidade elegível. Teste grátis e boleto em aberto não contam." },
  { title: "Você recebe uma licença MDM", text: "Os 12 meses só começam quando você ativa e o aparelho é confirmado." },
];

// Todos os números e a tabela vêm de referral_overview, que confere no banco se a pessoa é da loja.
function IndiqueEGanhe() {
  const { store } = useStore();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["referral-overview", store.id],
    queryFn: () => rpc<Overview>("referral_overview", { _store_id: store.id }),
  });

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Indique e ganhe"
        subtitle="Cada loja que assinar o Gestão MLI pelo seu link e pagar a primeira mensalidade elegível vale 1 licença MDM grátis por 12 meses."
        actions={<Button asChild variant="outline"><Link to="/app/indique-e-ganhe/licencas"><KeyRound className="mr-1 h-4 w-4" aria-hidden="true" />Minhas licenças</Link></Button>}
      />
      {error ? <LoadError error={error} onRetry={() => void refetch()} /> : isLoading || !data ? <LoadingState /> : (
        <>
          {!data.enabled && <p role="status" className="rounded-lg border border-warning/40 bg-warning/15 px-4 py-3 text-sm">O programa está pausado para novas indicações. As que já foram registradas continuam valendo.</p>}
          <section className="grid overflow-hidden rounded-2xl border bg-card shadow-sm lg:grid-cols-[minmax(0,1fr)_20rem]">
            <ShareLink code={data.code} />
            <div className="flex items-start gap-4 border-t bg-gold-soft p-6 lg:flex-col lg:justify-center lg:border-l lg:border-t-0">
              <Gift className="h-7 w-7 shrink-0 text-gold" aria-hidden="true" />
              <div>
                <p className="font-display text-lg font-semibold leading-snug">1 indicação válida = 1 licença MDM</p>
                <p className="mt-1 text-sm">12 meses grátis por licença ativada.</p>
                <p className="mt-2 text-xs text-muted-foreground">Cada licença cobre um aparelho. Sem limite de indicações.</p>
              </div>
            </div>
          </section>

          <ol className="grid gap-px overflow-hidden rounded-xl border bg-border md:grid-cols-3" aria-label="Como funciona">
            {STEPS.map((s, i) => (
              <li key={s.title} className="flex gap-3 bg-card p-4">
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-primary text-sm font-semibold text-primary-foreground" aria-hidden="true">{i + 1}</span>
                <div><p className="text-sm font-semibold">{s.title}</p><p className="mt-0.5 text-sm text-muted-foreground">{s.text}</p></div>
              </li>
            ))}
          </ol>

          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Lojas cadastradas" value={data.registered} />
            <Stat label="Com pagamento elegível confirmado" value={data.paid} />
            <Stat label="Licenças concedidas" value={data.granted} />
            <Stat label="Aguardando pagamento" value={data.waiting} />
          </dl>

          <section className="rounded-xl border bg-card shadow-sm">
            <h2 className="border-b px-4 py-3 font-semibold">Minhas indicações</h2>
            {data.referrals.length === 0
              ? <p className="px-4 py-10 text-center text-sm text-muted-foreground">Nenhuma loja se cadastrou pelo seu link ainda. Copie seu link e comece a compartilhar.</p>
              : <ReferralTable rows={data.referrals} />}
          </section>
        </>
      )}
    </div>
  );
}

function ShareLink({ code }: { code: string }) {
  const link = referralLink(code, window.location.origin, import.meta.env["VITE_PUBLIC_APP_URL"] as string | undefined);
  const local = isRestrictedPreview(link) || /^(localhost|127\.|\[::1\]|10\.|192\.168\.)/.test(new URL(link).hostname);
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      toast.success("Link copiado.");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2500);
    } catch {
      input.current?.select();
      toast.error("Não foi possível copiar. O link ficou selecionado: copie manualmente.");
    }
  }
  return (
    <div className="space-y-3 p-6">
      <Label htmlFor="ref-link" className="text-sm font-semibold">Seu link de indicação</Label>
      <Input ref={input} id="ref-link" readOnly value={link} onFocus={(e) => e.currentTarget.select()} className="h-11 bg-muted/50" aria-describedby="ref-help" />
      <div className="grid gap-2 sm:flex">
        <Button onClick={copy}>{copied ? <Check className="mr-1 h-4 w-4" aria-hidden="true" /> : <Copy className="mr-1 h-4 w-4" aria-hidden="true" />}{copied ? "Link copiado" : "Copiar link"}</Button>
        <Button asChild variant="outline"><a href={whatsappShareUrl(link)} target="_blank" rel="noopener noreferrer" aria-label="Compartilhar pelo WhatsApp"><MessageCircle className="mr-1 h-4 w-4" aria-hidden="true" />Compartilhar</a></Button>
      </div>
      <p id="ref-help" className="text-sm text-muted-foreground">Quem se cadastrar por este link fica vinculado à sua indicação automaticamente.</p>
      {local && <p className="text-xs text-warning-foreground">Este endereço é de teste e não abre para outras lojas. Copie o link pelo site publicado.</p>}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return <div className="flex flex-col justify-between rounded-xl border bg-card p-4"><dt className="text-sm text-muted-foreground">{label}</dt><dd className="mt-2 font-display text-2xl font-semibold">{value}</dd></div>;
}

function ReferralTable({ rows }: { rows: Row[] }) {
  return (
    <>
      <table className="hidden w-full text-sm md:table">
        <thead className="text-left text-xs text-muted-foreground"><tr className="border-b">
          {["Loja indicada", "Data do cadastro", "Status da indicação", "Status da recompensa", "Data de liberação"].map((h) => <th key={h} scope="col" className="px-4 py-3 font-medium">{h}</th>)}
        </tr></thead>
        <tbody className="divide-y">
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="max-w-64 truncate px-4 py-3 font-medium">{r.name}</td>
              <td className="px-4 py-3">{formatDate(r.created_at)}</td>
              <td className="px-4 py-3">{REFERRAL_LABEL[r.status]}</td>
              <td className="px-4 py-3"><RewardBadge status={r.reward_status} /></td>
              <td className="px-4 py-3">{r.granted_at ? formatDate(r.granted_at) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="divide-y md:hidden">
        {rows.map((r) => (
          <li key={r.id} className="space-y-2 p-4 text-sm">
            <p className="break-words font-medium">{r.name}</p>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
              <dt className="text-muted-foreground">Cadastro</dt><dd className="text-right">{formatDate(r.created_at)}</dd>
              <dt className="text-muted-foreground">Indicação</dt><dd className="text-right">{REFERRAL_LABEL[r.status]}</dd>
              <dt className="text-muted-foreground">Recompensa</dt><dd className="text-right"><RewardBadge status={r.reward_status} /></dd>
              <dt className="text-muted-foreground">Liberação</dt><dd className="text-right">{r.granted_at ? formatDate(r.granted_at) : "—"}</dd>
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

function LoadingState() {
  return (
    <div role="status" aria-label="Carregando" className="space-y-6">
      <Skeleton className="h-52 rounded-2xl" /><Skeleton className="h-24 rounded-xl" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>
      <Skeleton className="h-40 rounded-xl" />
    </div>
  );
}
