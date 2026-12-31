import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useMemo, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Loader2,
  MessageCircle,
  ShieldCheck,
  Star,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatBRL, formatCents } from "@/lib/money";
import { formatDate, formatDateTime, todayISO } from "@/lib/format";
import { cn } from "@/lib/utils";
import { mdmServerStatus, mdmSubscribe } from "@/lib/mdm.functions";
import { useMdmRegistry } from "@/components/mdm/shared";
import { slots } from "@/lib/mdm-dashboard";
import { Packages, type PackageChoice } from "@/components/mdm/Packages";
import { isPackage, priceLabel } from "@/lib/mdm-packages";
import {
  PAYMENT_LABEL,
  REQUEST_LABEL,
  REQUEST_STATUS_LABEL,
  STATUS_LABEL,
  cancelDate,
  capacity,
  changePreview,
  isOpen,
  missingContact,
  isContractable,
  nextStepText,
  pricePerDeviceCents,
  termsReady,
  validDocument,
  validTaxId,
  visiblePlans,
  type ContactField,
  type MdmPayment,
  type MdmPlan,
  type MdmRequest,
  type MdmSettings,
  type MdmSubscription,
} from "@/lib/mdm";
import { safeHref } from "@/lib/safe-url";


// Tabelas novas (0053) ainda fora dos tipos gerados: leitura pelo cliente com RLS, escrita só por RPC.
type Db = {
  from: (t: string) => any;
  rpc: (
    fn: string,
    a: Record<string, unknown>,
  ) => Promise<{ data: any; error: { message: string } | null }>;
}; // eslint-disable-line @typescript-eslint/no-explicit-any
const db = supabase as unknown as Db;
const date = (d: string | null | undefined) =>
  d ? formatDate(d.length === 10 ? `${d}T12:00:00` : d) : "—";

export function useMdm(storeId: string, preview = false) {
  return useQuery({
    queryKey: preview ? ["mdm", storeId, "previa"] : ["mdm", storeId],
    queryFn: async () => {
      const [s, p, subs, reqs, pays, acc] = await Promise.all([
        db.from("mdm_settings").select("*").eq("id", 1).maybeSingle(),
        // Prévia do administrador: a política do banco só entrega planos inativos a ele.
        preview ? db.from("mdm_plans").select("*").not("term_months", "is", null) : db.from("mdm_plans").select("*").eq("active", true),
        db
          .from("mdm_subscriptions")
          .select("*")
          .eq("store_id", storeId)
          .order("created_at", { ascending: false })
          .limit(5),
        db
          .from("mdm_requests")
          .select("*")
          .eq("store_id", storeId)
          .order("created_at", { ascending: false })
          .limit(30),
        db
          .from("mdm_payments")
          .select("*")
          .eq("store_id", storeId)
          .order("created_at", { ascending: false })
          .limit(24),
        // Cortesia do proprietário: decidida só no banco (mdm_is_complimentary), nunca por dado do navegador.
        db.rpc("mdm_access", { _store_id: storeId }),
      ]);
      const err = [s, p, subs, reqs, pays, acc].find((r) => r.error)?.error;
      if (err) throw new Error(err.message);
      const all = (subs.data ?? []) as MdmSubscription[];
      return {
        settings: s.data as MdmSettings | null,
        plans: visiblePlans(((p.data ?? []) as MdmPlan[]).map((x) => (preview ? { ...x, active: true } : x))),
        open: all.find(isOpen) ?? null,
        last: all[0] ?? null,
        requests: (reqs.data ?? []) as MdmRequest[],
        payments: (pays.data ?? []) as MdmPayment[],
        access: ((acc.data ?? { complimentary: false }) as MdmAccess),
      };
    },
  });
}

export type MdmAccess = { complimentary: boolean; provider_org_id?: string | null; technical_updated_at?: string | null };
export type Data = NonNullable<ReturnType<typeof useMdm>["data"]>;

// ---------------------------------------------------------------------------------------------------------
// Página comercial (tabela de preços: colunas no computador, um card abaixo do outro no celular)
export function Offer({ data, canManage, checkout, preview }: { data: Data; canManage: boolean; checkout: boolean; preview?: boolean }) {
  const { store } = useStore();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const s = data.settings;
  const open = data.open;
  const [proposal, setProposal] = useState(false);
  const [change, setChange] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // Pacote com pagamento online: a conclusão abre aqui mesmo e segue direto para a página do Asaas.
  const [concluding, setConcluding] = useState(false);
  // Um token por plano nesta visita: cliques repetidos repetem o mesmo pedido (o banco também nunca duplica).
  const tokens = useRef(new Map<string, string>());
  const priced = data.plans.filter(isContractable);
  const custom = data.plans.find((p) => p.is_custom);
  const packs = data.plans.filter(isPackage);
  const ready = termsReady(s);
  const openProposal = !!data.requests.find((r) => r.kind === "proposta" && r.status === "aberta");
  const max = Math.max(0, ...priced.map((p) => p.device_limit ?? 0));
  const common = s?.benefits ?? [];
  const draft = open?.status === "iniciada";

  // Já contratado: mais certificados ou renovação viram pedido à equipe, sem mexer no que está valendo.
  const more = !!open && !draft;
  async function pickPackage(c: PackageChoice) {
    if (busy) return;
    setBusy("pacote");
    try {
      const r = more
        ? await db.rpc("mdm_request_proposal", { _store_id: store.id, _desired_devices: c.qty, _message: `Comprar mais ${c.qty} certificado(s) de ${c.term} meses, no ${c.method === "pix" ? "Pix" : "cartão"}.` })
        : await db.rpc("mdm_start_package", { _store_id: store.id, _term: c.term, _qty: c.qty, _method: c.method, _client_token: crypto.randomUUID() });
      if (r.error) throw new Error(r.error.message);
      await qc.invalidateQueries({ queryKey: ["mdm", store.id] });
      if (more) toast.success("Pedido enviado. A equipe vai entrar em contato.");
      else if (checkout && ready && s) setConcluding(true);
      else navigate({ to: "/app/mdm/dashboard" });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function start(p: MdmPlan) {
    if (busy) return;
    if (open && !draft) {
      navigate({ to: "/app/mdm/dashboard" });
      return;
    }
    setBusy(p.id);
    try {
      let t = tokens.current.get(p.id);
      if (!t) {
        t = crypto.randomUUID();
        tokens.current.set(p.id, t);
      }
      const r = await db.rpc("mdm_start", { _store_id: store.id, _plan_id: p.id, _client_token: t });
      if (r.error) throw new Error(r.error.message);
      await qc.invalidateQueries({ queryKey: ["mdm", store.id] });
      navigate({ to: "/app/mdm/dashboard" });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const action = (p: MdmPlan): { label: string; disabled: boolean; current: boolean } => {
    if (!canManage) return { label: "Contratar plano", disabled: true, current: false };
    if (!open) return { label: "Contratar plano", disabled: false, current: false };
    if (open.plan_id === p.id)
      return { label: draft ? "Continuar com este plano" : "Plano atual", disabled: !draft, current: true };
    if (draft) return { label: "Escolher este plano", disabled: false, current: false };
    return { label: open.status === "ativa" ? "Mudar para este plano" : "Indisponível", disabled: open.status !== "ativa", current: false };
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {concluding && draft && s && (
        <ConcludeDialog
          sub={open}
          settings={s}
          online={checkout && !!open.term_months}
          onClose={() => {
            setConcluding(false);
            navigate({ to: "/app/mdm/dashboard" });
          }}
        />
      )}
      {open && (
        <div className="flex flex-col gap-3 rounded-xl border border-gold/40 bg-card p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
          <p>
            {draft ? (
              <>Plano escolhido: <b>{open.plan_name}</b>. A contratação ainda não foi concluída. Você pode trocar de plano abaixo sem perder o que já cadastrou.</>
            ) : (
              <>Seu MDM: <b>{open.plan_name}</b> · {STATUS_LABEL[open.status]}. A contratação continua valendo enquanto você vê os planos.</>
            )}
          </p>
          <Button asChild variant="outline" className="shrink-0">
            <Link to="/app/mdm/dashboard">Voltar para a dashboard</Link>
          </Button>
        </div>
      )}
      <header>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-gold-soft px-3 py-1 text-xs font-semibold text-gold">
          <ShieldCheck className="h-3.5 w-3.5" />
          MDM
        </span>
        <h1 className="mt-3 font-display text-3xl font-bold sm:text-4xl">{s?.headline || "MDM para sua loja"}</h1>
        <p className="mt-1 text-muted-foreground sm:text-lg">{s?.intro || "Escolha quantos telefones deseja gerenciar."}</p>
        {!open && data.last?.status === "recusada" && (
          <p className="mt-3 text-sm text-muted-foreground">
            Sua última solicitação não foi aprovada{data.last.status_note ? `: ${data.last.status_note}` : "."}
          </p>
        )}
        {!open && data.last?.status === "cancelada" && data.last.terms_accepted_at && (
          <p className="mt-3 text-sm text-muted-foreground">
            Sua assinatura anterior foi encerrada{data.last.cancel_effective_date ? ` em ${date(data.last.cancel_effective_date)}` : ""}.
          </p>
        )}
      </header>

      {!canManage && !preview && (
        <p className="rounded-lg border bg-muted/40 p-3 text-sm">
          Só o proprietário ou quem gerencia a equipe pode contratar ou alterar o MDM.
        </p>
      )}

      {packs.length > 0 ? (
        <Packages
          plans={packs}
          feePct={Number(s?.card_fee_pct ?? 0)}
          maxInstallments={s?.card_max_installments ?? 1}
          initial={draft && open.term_months && open.pay_method ? { term: open.term_months, qty: open.device_limit, method: open.pay_method } : undefined}
          busy={busy === "pacote"}
          disabled={!canManage || (more && openProposal)}
          action={(c) => (more ? (openProposal ? "Pedido em análise" : "Pedir à equipe") : `Contratar ${c.qty} ${c.qty === 1 ? "certificado" : "certificados"}`)}
          note={checkout ? "Depois de aceitar os termos, você paga na página do Asaas. O serviço fica ativo depois do pagamento confirmado e da ativação pela equipe; a validade conta da ativação." : "Contratar ainda não é pagar: a equipe entra em contato para combinar o pagamento e ativa o serviço depois de confirmado. A validade conta da ativação."}
          onSubmit={pickPackage}
        />
      ) : priced.length === 0 ? (
        <div className="rounded-xl border bg-card p-6">
          <p className="font-semibold">Os planos ainda estão sendo definidos</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Solicite uma proposta e a equipe entra em contato com os valores para a quantidade de telefones da sua loja.
          </p>
          <ProposalButton canManage={canManage} open={openProposal} onClick={() => setProposal(true)} />
        </div>
      ) : (
        <PriceTable
          plans={priced}
          common={common}
          busy={busy}
          action={action}
          onPick={(p) => (open?.status === "ativa" && open.plan_id !== p.id ? setChange(true) : start(p))}
        />
      )}

      {packs.length === 0 && priced.length > 0 && (
        <div className="flex flex-col gap-3 rounded-xl border bg-card p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-lg font-semibold">{custom?.name || `Precisa gerenciar mais de ${max} telefones?`}</p>
            {custom?.description && <p className="text-sm text-muted-foreground">{custom.description}</p>}
          </div>
          <Button
            variant="outline"
            className="border-gold text-gold hover:bg-gold-soft hover:text-gold sm:min-w-48"
            disabled={!canManage || openProposal}
            onClick={() => setProposal(true)}
          >
            {openProposal ? "Proposta em análise" : "Falar com a equipe"}
          </Button>
        </div>
      )}

      <div className="space-y-1 text-xs text-muted-foreground">
        {priced.length > 0 && !open && (
          <p className="text-sm">
            Ao contratar, a dashboard do MDM abre na hora para você já cadastrar clientes e iPhones. Contratar não é
            pagamento: o serviço só fica ativo depois do pagamento confirmado e da ativação pela equipe.
          </p>
        )}
        {(priced.length > 0 || packs.length > 0) && !ready && (
          <p>Os termos do serviço ainda não foram publicados: a conclusão da contratação abre assim que forem.</p>
        )}
        {!checkout && priced.length > 0 && (
          <p>Pagamento online ainda não disponível: a equipe entra em contato para combinar o pagamento. Nada é cobrado pelo sistema.</p>
        )}
        <p>{packs.length > 0 ? "1 certificado = 1 iPhone gerenciado pelo MDM ao mesmo tempo. Não se refere a linhas nem chips." : "Telefones = aparelhos gerenciados pelo MDM ao mesmo tempo. Não se refere a linhas nem chips."}</p>
      </div>

      {proposal && <ProposalDialog onClose={() => setProposal(false)} />}
      {change && open && (
        <ChangeDialog sub={open} plans={data.plans} rule={s?.change_rule ?? ""} onClose={() => setChange(false)} />
      )}
    </div>
  );
}

// No computador as linhas (nome, preço, valor por telefone, benefícios, botão) ficam alinhadas entre as colunas.
const COLS: Record<number, string> = {
  1: "lg:grid-cols-1 lg:max-w-md",
  2: "lg:grid-cols-2 lg:max-w-4xl",
  3: "lg:grid-cols-3",
  4: "lg:grid-cols-4",
};
function PriceTable({
  plans,
  common,
  busy,
  action,
  onPick,
}: {
  plans: MdmPlan[];
  common: string[];
  busy: string | null;
  action: (p: MdmPlan) => { label: string; disabled: boolean; current: boolean };
  onPick: (p: MdmPlan) => void;
}) {
  return (
    <div className={cn("grid gap-4 md:grid-cols-2", COLS[Math.min(plans.length, 4)])}>
      {plans.map((p) => {
        const per = pricePerDeviceCents(p);
        const benefits = (p.benefits.length > 0 ? p.benefits : common).slice(0, 6);
        const a = action(p);
        return (
          <div
            key={p.id}
            className={cn(
              "relative flex flex-col gap-3 rounded-2xl border bg-card p-6 md:row-span-5 md:grid md:grid-rows-subgrid md:gap-y-3",
              p.recommended && "border-2 border-gold",
              a.current && "ring-1 ring-gold/60",
            )}
          >
            {(p.recommended || a.current) && (
              <span className="absolute right-4 top-4 inline-flex items-center gap-1 rounded-full bg-gold px-2.5 py-0.5 text-xs font-semibold text-gold-foreground">
                {a.current ? <Check className="h-3 w-3" /> : <Star className="h-3 w-3 fill-current" />}
                {a.current ? "Escolhido" : "Recomendado"}
              </span>
            )}
            <div className={cn((p.recommended || a.current) && "pr-28")}>
              <p className="font-display text-2xl font-bold">{p.name}</p>
              <p className="text-lg text-muted-foreground">{p.device_limit} telefones</p>
            </div>
            <p className="mt-2">
              <span className="font-display text-3xl font-bold tabular-nums">{formatBRL(p.monthly_price)}</span>{" "}
              <span className="text-lg text-muted-foreground">/mês</span>
            </p>
            <p className="text-muted-foreground">
              {per != null && (
                <>
                  <span className="tabular-nums text-foreground">{formatCents(per)}</span> por telefone/mês
                </>
              )}
            </p>
            <div className="border-t pt-4">
              {p.description && <p className="mb-2 text-sm text-muted-foreground">{p.description}</p>}
              {benefits.length > 0 && (
                <ul className="space-y-2">
                  {benefits.map((b) => (
                    <li key={b} className="flex gap-2.5">
                      <Check className="mt-0.5 h-5 w-5 shrink-0 text-gold" />
                      {b}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <Button
              size="lg"
              className="mt-2 w-full self-end bg-gold text-base font-semibold text-gold-foreground hover:bg-gold/90"
              disabled={a.disabled || !!busy}
              onClick={() => onPick(p)}
            >
              {busy === p.id ? <Loader2 className="h-4 w-4 animate-spin" /> : a.label}
            </Button>
          </div>
        );
      })}
    </div>
  );
}

function ProposalButton({
  canManage,
  open,
  onClick,
}: {
  canManage: boolean;
  open: boolean;
  onClick: () => void;
}) {
  return (
    <Button variant="outline" className="mt-4" disabled={!canManage || open} onClick={onClick}>
      {open ? "Proposta em análise" : "Falar com a equipe"}
    </Button>
  );
}

const FIELD_LABEL: Record<ContactField, string> = {
  responsavel: "Nome do responsável",
  razao_social: "Razão social ou nome completo",
  documento: "CNPJ ou CPF",
  email: "E-mail para contato",
  telefone: "Telefone / WhatsApp",
};

/** "Concluir contratação": contato + aceite dos termos sobre o plano já escolhido (mdm_subscribe converte a iniciada). */
export function ConcludeDialog({
  sub,
  settings,
  online,
  onClose,
}: {
  sub: MdmSubscription;
  settings: MdmSettings;
  /** Paga na página do Asaas: todos os dados de cobrança são obrigatórios e podem ser corrigidos aqui. */
  online: boolean;
  onClose: () => void;
}) {
  const plan = { id: sub.plan_id, name: sub.plan_name, device_limit: sub.device_limit, monthly_price: sub.monthly_price, term: sub.term_months };
  const { store } = useStore();
  const qc = useQueryClient();
  const subscribe = useServerFn(mdmSubscribe);
  const fields = useMemo<ContactField[]>(() => (online ? ["responsavel", "razao_social", "documento", "email", "telefone"] : missingContact(store)), [online, store]);
  const [form, setForm] = useState<Record<string, string>>(() => ({
    ...(online ? { razao_social: store.legal_name ?? "", documento: store.document ?? "", email: store.email ?? "", telefone: store.phone ?? "" } : {}),
  }));
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [token] = useState(() => crypto.randomUUID());

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (fields.includes("documento") && (online ? !validTaxId(form["documento"] ?? "") : form["documento"] && !validDocument(form["documento"]))) {
      toast.error("CNPJ ou CPF inválido.");
      return;
    }
    if (!plan.id) {
      toast.error("Este plano não está mais disponível. Escolha outro em Ver planos.");
      return;
    }
    if (!termsReady(settings)) {
      toast.error("Os termos do serviço ainda não foram publicados. A contratação abre assim que forem.");
      return;
    }
    if (!accepted) {
      toast.error("Leia e aceite os termos do serviço.");
      return;
    }
    setBusy(true);
    setPayError(null);
    try {
      const contact = {
        responsavel: form["responsavel"]?.trim() || undefined,
        razao_social: (form["razao_social"] ?? store.legal_name ?? "").trim() || undefined,
        documento: (form["documento"] ?? store.document ?? "").trim() || undefined,
        email: (form["email"] ?? store.email ?? "").trim() || undefined,
        telefone: (form["telefone"] ?? store.phone ?? "").trim() || undefined,
      };
      const r = await subscribe({
        data: {
          storeId: store.id,
          planId: plan.id!,
          termsVersion: settings.terms_version!,
          clientToken: token,
          contact,
        },
      });
      if (r.checkoutUrl) {
        setRedirecting(true);
        window.location.href = r.checkoutUrl;
        return;
      }
      if (r.mode === "provedor" && r.status === "aguardando_pagamento") {
        // Contratação gravada, página não abriu: o mesmo botão tenta de novo (mesmo token, nada é duplicado).
        setPayError(r.checkoutError ?? "Não foi possível abrir a página de pagamento agora. Nada foi cobrado. Tente de novo.");
        await qc.invalidateQueries({ queryKey: ["mdm", store.id] });
        return;
      }
      toast.success("Contratação concluída. A equipe vai entrar em contato para combinar o pagamento.");
      await qc.invalidateQueries({ queryKey: ["mdm", store.id] });
      onClose();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Concluir contratação</DialogTitle>
          <DialogDescription>{store.name}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4 text-sm">
          <div className="rounded-lg border bg-muted/30 p-3">
            <p className="font-semibold">{plan.name}</p>
            <p>
              Até <b>{plan.device_limit}</b> aparelhos gerenciados
            </p>
            <p>
              <b>{formatBRL(plan.monthly_price)}</b> {plan.term ? `por ${plan.term} meses, pagamento único no ${sub.pay_method === "cartao" ? "cartão" : "Pix"}` : "por mês"}
              {pricePerDeviceCents(plan) != null
                ? ` (${formatCents(pricePerDeviceCents(plan)!)} por aparelho)`
                : ""}
            </p>
            <p className="mt-2 text-xs text-muted-foreground">
              {online
                ? "Você paga na página segura do Asaas. O MDM fica ativo depois que o Asaas confirmar o pagamento e a configuração terminar."
                : "O serviço só fica ativo depois do pagamento confirmado e da ativação feita pela equipe."}{plan.term ? " A validade conta da ativação." : ` Mudanças de plano: ${settings.change_rule}`}
            </p>
          </div>
          <div className="space-y-3">
            {fields.map((f) => (
              <div key={f} className="space-y-1">
                <Label htmlFor={`mdm-${f}`}>
                  {FIELD_LABEL[f]}
                  {online || f === "responsavel" ? " *" : ""}
                </Label>
                <Input
                  id={`mdm-${f}`}
                  required={online || f === "responsavel"}
                  type={f === "email" ? "email" : "text"}
                  inputMode={f === "documento" || f === "telefone" ? "numeric" : undefined}
                  value={form[f] ?? ""}
                  onChange={(e) => setForm({ ...form, [f]: e.target.value })}
                />
              </div>
            ))}
            {fields.length === 1 && (
              <p className="text-xs text-muted-foreground">
                Os demais dados vêm do cadastro da loja.
              </p>
            )}
          </div>
          <div>
            <p className="mb-1 font-medium">Termos do serviço · versão {settings.terms_version}</p>
            <div className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg border p-3 text-xs text-muted-foreground">
              {settings.terms_text}
            </div>
            <label className="mt-2 flex items-start gap-2">
              <Checkbox
                checked={accepted}
                onCheckedChange={(v) => setAccepted(v === true)}
                className="mt-0.5"
              />
              <span>Li e aceito os termos do serviço (versão {settings.terms_version}).</span>
            </label>
          </div>
          <p className="text-xs text-muted-foreground">
            Nunca pediremos a senha da Conta Apple nem dados de acesso dos seus clientes.
          </p>
          {payError && (
            <p role="alert" className="rounded-lg border border-destructive/50 bg-destructive/5 p-3 text-destructive">
              {payError}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={redirecting} onClick={onClose}>
              Voltar
            </Button>
            <Button disabled={busy || redirecting || !accepted}>
              {(busy || redirecting) && online && <Loader2 className="h-4 w-4 animate-spin" />}
              {redirecting ? "Abrindo o pagamento…" : busy ? (online ? "Gerando o pagamento…" : "Enviando…") : online ? (payError ? "Tentar de novo" : "Ir para pagamento") : "Concluir contratação"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ProposalDialog({ onClose }: { onClose: () => void }) {
  const { store } = useStore();
  const qc = useQueryClient();
  const [devices, setDevices] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await db.rpc("mdm_request_proposal", {
      _store_id: store.id,
      _desired_devices: devices ? Number(devices) : null,
      _message: msg,
    });
    setBusy(false);
    if (r.error) {
      toast.error(r.error.message);
      return;
    }
    toast.success("Pedido enviado. A equipe vai entrar em contato.");
    await qc.invalidateQueries({ queryKey: ["mdm", store.id] });
    onClose();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Solicitar proposta</DialogTitle>
          <DialogDescription>
            A equipe responde com os valores para a sua necessidade.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3 text-sm">
          <div className="space-y-1">
            <Label htmlFor="mdm-dev">Quantos aparelhos você quer gerenciar?</Label>
            <Input
              id="mdm-dev"
              inputMode="numeric"
              value={devices}
              onChange={(e) => setDevices(e.target.value.replace(/\D/g, "").slice(0, 6))}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="mdm-msg">Mensagem (opcional)</Label>
            <Textarea
              id="mdm-msg"
              maxLength={2000}
              value={msg}
              onChange={(e) => setMsg(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Voltar
            </Button>
            <Button disabled={busy}>{busy ? "Enviando…" : "Enviar pedido"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Painel da assinatura
export function Panel({ sub, data, canManage }: { sub: MdmSubscription; data: Data; canManage: boolean }) {
  const s = data.settings;
  const { store } = useStore();
  const reg = useMdmRegistry(store.id);
  const use = slots(reg.data?.phones ?? [], sub.device_limit, sub.devices_enrolled);
  // Prévia de redução considera as vagas ocupadas (pendentes + gerenciados), como o banco.
  const subUsed = { ...sub, devices_enrolled: reg.data ? use.used : sub.devices_enrolled };
  const [change, setChange] = useState(false);
  const [cancel, setCancel] = useState(false);
  const openChange = data.requests.find(
    (r) =>
      r.subscription_id === sub.id &&
      r.status === "aberta" &&
      (r.kind === "aumento" || r.kind === "reducao" || r.kind === "cancelamento"),
  );

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Meu plano</h2>
        <div className="flex flex-wrap gap-2">
            {canManage && sub.status === "ativa" && (sub.term_months ? (
              <Button asChild><Link to="/app/mdm/planos">Comprar mais certificados</Link></Button>
            ) : (
              <Button onClick={() => setChange(true)} disabled={!!openChange}>
                Aumentar capacidade
              </Button>
            ))}
            {canManage && sub.status === "ativa" && (
              <Button variant="outline" onClick={() => setCancel(true)} disabled={!!openChange}>
                Solicitar cancelamento
              </Button>
            )}
            {canManage && sub.status === "ativa" && !sub.term_months && (
              <Button variant="outline" onClick={() => setChange(true)} disabled={!!openChange}>
                Solicitar alteração de plano
              </Button>
            )}
            <SupportButton settings={s} />
        </div>
      </div>

      <div
        className={cn(
          "flex gap-3 rounded-xl border p-4 text-sm",
          sub.status === "ativa" ? "bg-card" : "border-gold/40 bg-gold-soft/40",
        )}
      >
        {sub.status === "ativa" ? (
          <CheckCircle2 className="h-5 w-5 shrink-0 text-gold" />
        ) : (
          <Clock className="h-5 w-5 shrink-0 text-gold" />
        )}
        <p>{nextStepText(sub)}</p>
      </div>
      {openChange && (
        <p className="text-sm text-muted-foreground">
          Solicitação em análise: {REQUEST_LABEL[openChange.kind]}
          {openChange.to_limit
            ? ` para ${openChange.to_limit} aparelhos (${formatBRL(openChange.to_price)}/mês)`
            : ""}
          . {openChange.effective_note}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile
          label="Plano contratado"
          value={sub.plan_name}
          hint={`Até ${sub.device_limit} aparelhos`}
        />
        <Tile
          label="Valor da assinatura"
          value={priceLabel(sub.monthly_price, sub.term_months)}
          hint={sub.terms_version ? `Termos aceitos: versão ${sub.terms_version}` : "Termos ainda não aceitos"}
        />
        <Tile
          label="Pagamento"
          value={PAYMENT_LABEL[sub.payment_status]}
          badge={
            sub.payment_status === "pago"
              ? "ok"
              : sub.payment_status === "falhou" || sub.payment_status === "estornado"
                ? "bad"
                : "wait"
          }
        />
        <Tile
          label="Ativação do serviço"
          value={STATUS_LABEL[sub.status]}
          badge={
            sub.status === "ativa"
              ? "ok"
              : sub.status === "cancelamento_solicitado"
                ? "bad"
                : "wait"
          }
        />
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <div className="rounded-xl border bg-card p-4 lg:col-span-2">
          <p className="text-xs uppercase tracking-wider text-muted-foreground">Uso do plano</p>
          {reg.data ? (
            <>
              <p className="mt-1 font-display text-2xl font-bold tabular-nums">
                {use.used}{" "}
                <span className="text-base font-normal text-muted-foreground">de {sub.device_limit} telefones</span>
              </p>
              <Progress value={use.pct} className="mt-3" aria-label="Uso da capacidade" />
              <p className={cn("mt-2 text-sm", use.over && "text-destructive")}>
                {use.over ? `${use.used - sub.device_limit} telefone(s) acima do limite contratado.` : `${use.free} vaga(s) disponível(is).`}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {use.managed} gerenciado(s) + {use.pending} inscrição(ões) pendente(s){sub.devices_enrolled != null ? ` · fornecedor informa ${sub.devices_enrolled}` : ""}. A redução de plano só é aceita se couber nas vagas ocupadas.
              </p>
            </>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">Aguardando sincronização.</p>
          )}
        </div>
        <Tile
          label={sub.term_months ? "Certificados válidos até" : "Próxima cobrança"}
          value={sub.next_charge_date ? date(sub.next_charge_date) : sub.term_months ? "Conta da ativação" : "Ainda não informada"}
          hint={sub.payment_mode === "manual" ? "Pagamento combinado com a equipe" : undefined}
        />
      </div>

      <section className="rounded-xl border bg-card p-4">
        <h2 className="font-semibold">Ativação e vinculação dos aparelhos</h2>
        {s?.activation_guide ? (
          <div className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">
            {s.activation_guide}
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">
            As orientações de ativação serão publicadas pela equipe assim que o fluxo do fornecedor
            for confirmado. Não faça nenhuma alteração nos aparelhos antes disso.
          </p>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          Nunca pediremos a senha da Conta Apple nem dados de acesso dos seus clientes.
        </p>
      </section>

      <div className="grid gap-3">
        <section className="rounded-xl border bg-card p-4">
          <h2 className="font-semibold">Solicitações</h2>
          <ul className="mt-2 divide-y text-sm">
            {data.requests
              .filter((r) => r.subscription_id === sub.id || r.kind === "proposta")
              .map((r) => (
                <li key={r.id} className="py-2">
                  <p className="flex flex-wrap justify-between gap-2">
                    <span>
                      {REQUEST_LABEL[r.kind]}
                      {r.to_limit ? ` · ${r.to_limit} aparelhos` : ""}
                    </span>
                    <span className="text-muted-foreground">
                      {REQUEST_STATUS_LABEL[r.status]} · {formatDate(r.created_at)}
                    </span>
                  </p>
                  {r.resolution_note && (
                    <p className="text-xs text-muted-foreground">{r.resolution_note}</p>
                  )}
                </li>
              ))}
          </ul>
        </section>
      </div>

      {change && (
        <ChangeDialog
          sub={subUsed}
          plans={data.plans}
          rule={s?.change_rule ?? ""}
          onClose={() => setChange(false)}
        />
      )}
      {cancel && (
        <CancelDialog
          sub={sub}
          noticeDays={s?.cancel_notice_days ?? 30}
          onClose={() => setCancel(false)}
        />
      )}
    </div>
  );
}

export function Tile({
  label,
  value,
  hint,
  badge,
}: {
  label: string;
  value: string;
  hint?: string | undefined;
  badge?: "ok" | "wait" | "bad";
}) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <p className="text-xs uppercase tracking-wider text-muted-foreground">{label}</p>
      {badge ? (
        <Badge
          className="mt-2"
          variant={badge === "ok" ? "secondary" : badge === "bad" ? "destructive" : "outline"}
        >
          {value}
        </Badge>
      ) : (
        <p className="mt-1 font-display text-lg font-bold">{value}</p>
      )}
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function SupportButton({ settings }: { settings: MdmSettings | null }) {
  if (!settings?.support_url)
    return (
      <Button variant="ghost" disabled title="Canal de suporte ainda não configurado">
        <MessageCircle className="h-4 w-4" />
        Falar com o suporte
      </Button>
    );
  return (
    <Button variant="ghost" asChild>
      <a href={safeHref(settings.support_url)} target="_blank" rel="noopener noreferrer">
        <MessageCircle className="h-4 w-4" />
        {settings.support_label || "Falar com o suporte"}
      </a>
    </Button>
  );
}

function ChangeDialog({
  sub,
  plans,
  rule,
  onClose,
}: {
  sub: MdmSubscription;
  plans: MdmPlan[];
  rule: string;
  onClose: () => void;
}) {
  const { store } = useStore();
  const qc = useQueryClient();
  const options = plans.filter((p) => isContractable(p) && p.device_limit !== sub.device_limit);
  const [pick, setPick] = useState<string>(
    options.find((p) => (p.device_limit ?? 0) > sub.device_limit)?.id ?? options[0]?.id ?? "",
  );
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const plan = options.find((p) => p.id === pick);
  const pv = plan ? changePreview(sub, plan) : null;
  async function submit() {
    if (!plan || !pv?.ok) return;
    setBusy(true);
    const r = await db.rpc("mdm_request_change", {
      _store_id: store.id,
      _plan_id: plan.id,
      _message: msg,
    });
    setBusy(false);
    if (r.error) {
      toast.error(r.error.message);
      return;
    }
    toast.success("Solicitação enviada. A mudança vale depois da confirmação da equipe.");
    await qc.invalidateQueries({ queryKey: ["mdm", store.id] });
    onClose();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Mudar a capacidade</DialogTitle>
          <DialogDescription>
            Plano atual: {sub.plan_name}, até {sub.device_limit} aparelhos,{" "}
            {formatBRL(sub.monthly_price)}/mês.
          </DialogDescription>
        </DialogHeader>
        {options.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Não há outros planos disponíveis. Fale com o suporte para uma proposta.
          </p>
        ) : (
          <div className="space-y-3 text-sm">
            <div className="grid gap-2">
              {options.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPick(p.id)}
                  className={cn(
                    "rounded-lg border p-3 text-left",
                    pick === p.id && "border-gold ring-1 ring-gold/40",
                  )}
                >
                  <span className="font-medium">{p.name}</span> · até {p.device_limit} aparelhos ·{" "}
                  {formatBRL(p.monthly_price)}/mês
                </button>
              ))}
            </div>
            {pv && !pv.ok && <p className="text-destructive">{pv.reason}</p>}
            {pv?.ok && (
              <div className="rounded-lg border bg-muted/30 p-3">
                <p>
                  {pv.kind === "aumento" ? "Aumento" : "Redução"} de {pv.fromLimit} para{" "}
                  <b>{pv.toLimit}</b> aparelhos.
                </p>
                <p>
                  Novo valor: <b>{formatBRL(pv.toPrice)}/mês</b> ({pv.diff >= 0 ? "+" : "−"}
                  {formatBRL(Math.abs(pv.diff))}).
                </p>
                <p className="mt-1 text-xs text-muted-foreground">Quando vale: {rule}</p>
                {pv.warning && <p className="mt-1 text-xs text-muted-foreground">{pv.warning}</p>}
              </div>
            )}
            <Textarea
              placeholder="Observação (opcional)"
              maxLength={2000}
              value={msg}
              onChange={(e) => setMsg(e.target.value)}
            />
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Voltar
          </Button>
          <Button disabled={busy || !pv?.ok} onClick={submit}>
            {busy ? "Enviando…" : "Solicitar mudança"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CancelDialog({
  sub,
  noticeDays,
  onClose,
}: {
  sub: MdmSubscription;
  noticeDays: number;
  onClose: () => void;
}) {
  const { store } = useStore();
  const qc = useQueryClient();
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const end = cancelDate(sub, noticeDays, todayISO());
  async function submit() {
    setBusy(true);
    const r = await db.rpc("mdm_request_cancel", { _store_id: store.id, _message: msg });
    setBusy(false);
    if (r.error) {
      toast.error(r.error.message);
      return;
    }
    toast.success("Cancelamento solicitado.");
    await qc.invalidateQueries({ queryKey: ["mdm", store.id] });
    onClose();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Solicitar cancelamento</DialogTitle>
          <DialogDescription>
            {sub.plan_name} · {priceLabel(sub.monthly_price, sub.term_months)}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <p>
            Encerramento previsto: <b>{date(end)}</b>.
          </p>
          <p className="text-muted-foreground">
            O pedido passa pela equipe. Nenhum perfil é removido e nenhum comando é enviado aos
            aparelhos automaticamente; a equipe orienta os próximos passos.
          </p>
          <Textarea
            placeholder="Motivo (opcional)"
            maxLength={2000}
            value={msg}
            onChange={(e) => setMsg(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Voltar
          </Button>
          <Button variant="destructive" disabled={busy} onClick={submit}>
            {busy ? "Enviando…" : "Confirmar pedido"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
