import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/components/mdm/shared";
import { ConfirmDialog } from "@/components/admin/PlatformTabs";
import { ensureStoreContext } from "@/components/admin/StoreContext";
import { PAYMENT_LABEL } from "@/components/admin/StorePayments";
import { LoadError, RewardBadge } from "@/components/referral/shared";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatBRL } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/format";
import { ISSUE_LABEL, REFERRAL_LABEL, REVIEW_LABEL, REWARD_LABEL, type ReferralStatus, type RewardStatus } from "@/lib/referral";

// Gestão do "Indique e ganhe". Papel conferido no banco em cada função (admin; configuração só super_admin).

type Config = { enabled: boolean; rule: { version: number; plan_ids: string[]; created_at: string } | null; plans: Array<{ id: string; name: string; monthly_price: number; active: boolean }> };
type Row = {
  id: string; referrer_id: string; referrer: string; referred: string; origin: string; visited_at: string; created_at: string; status: ReferralStatus; issue: string | null;
  payment: { source: string; provider: string | null; reference: string; amount: number | null; status: string; paid_at: string | null; plan: string | null } | null;
  reward: { id: string; status: RewardStatus; before: RewardStatus | null; review_reason: string | null; rule_version: number; granted_at: string; requested_at: string | null; activated_at: string | null; expires_at: string | null;
    phone_id: string | null; phone: string | null; phone_hint: string | null; provider_device_id: string | null } | null;
  events: Array<{ kind: string; detail: string | null; at: string }>;
};
type Confirm = { title: string; description: string; destructive?: boolean; run: (reason: string) => Promise<string | void> };

const RESULT: Record<string, string> = {
  concedida: "Recompensa concedida.", em_analise: "Recompensa criada e enviada para análise.", ja_concedida: "Esta indicação já tem recompensa; nada mudou.",
  sem_pagamento: "Ainda não há pagamento confirmado desta loja.",
};

export function ReferralAdmin({ superAdmin }: { superAdmin: boolean }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const reload = () => { for (const k of ["admin-referrals", "admin-referral-config", "admin-audit"]) void qc.invalidateQueries({ queryKey: [k] }); };
  return (
    <div className="space-y-6">
      <ProgramConfig superAdmin={superAdmin} onConfirm={setConfirm} />
      <ReferralList onConfirm={setConfirm} reload={reload} />
      {confirm && <ConfirmDialog title={confirm.title} description={confirm.description} destructive={confirm.destructive} onClose={() => setConfirm(null)}
        onConfirm={async (reason) => {
          try { toast.success((await confirm.run(reason)) ?? "Registrado na auditoria."); } catch (e) { return (e as Error).message; }
          reload(); return null;
        }} />}
    </div>
  );
}

function ProgramConfig({ superAdmin, onConfirm }: { superAdmin: boolean; onConfirm: (c: Confirm) => void }) {
  const { data, error, refetch } = useQuery({ queryKey: ["admin-referral-config"], queryFn: () => rpc<Config>("admin_referral_config", {}) });
  const [draft, setDraft] = useState<{ enabled: boolean; plans: string[] } | null>(null);
  if (error) return <LoadError error={error} onRetry={() => void refetch()} />;
  if (!data) return <p role="status" className="text-sm text-muted-foreground">Carregando…</p>;
  const f = draft ?? { enabled: data.enabled, plans: data.rule?.plan_ids ?? [] };
  const auto = (data.rule?.plan_ids.length ?? 0) > 0;
  return (
    <section className="space-y-4 rounded-xl border bg-card p-4 text-sm">
      <div>
        <h2 className="font-semibold">Programa Indique e ganhe</h2>
        <p className="mt-1 text-muted-foreground">Concessão automática: <b className="text-foreground">{auto ? "ligada" : "desligada até escolher os planos elegíveis"}</b>{data.rule ? ` · regra versão ${data.rule.version}, de ${formatDate(data.rule.created_at)}` : ""}. Mudanças valem só para as próximas concessões.</p>
      </div>
      <label className="flex items-center gap-2"><Switch checked={f.enabled} disabled={!superAdmin} onCheckedChange={(v) => setDraft({ ...f, enabled: v })} />Aceitar novas indicações</label>
      <fieldset className="space-y-2" disabled={!superAdmin}>
        <legend className="mb-1 font-medium">Planos do Gestão elegíveis</legend>
        {data.plans.length === 0 && <p className="text-muted-foreground">Nenhum plano cadastrado. Crie os planos na aba Planos e volte aqui.</p>}
        {data.plans.map((p) => (
          <label key={p.id} className="flex items-center gap-2">
            <Checkbox checked={f.plans.includes(p.id)} disabled={!superAdmin} onCheckedChange={(v) => setDraft({ ...f, plans: v === true ? [...f.plans, p.id] : f.plans.filter((x) => x !== p.id) })} />
            {p.name} · {formatBRL(p.monthly_price)}/mês{p.active ? "" : " · inativo"}
          </label>
        ))}
      </fieldset>
      {superAdmin
        ? <Button size="sm" disabled={!draft} onClick={() => onConfirm({
            title: "Salvar configuração do programa", description: `${f.enabled ? "Novas indicações serão aceitas" : "Novas indicações ficam pausadas"}; ${f.plans.length ? `${f.plans.length} plano(s) elegível(is)` : "sem planos elegíveis, a concessão automática fica desligada"}.`,
            run: async (reason) => { await rpc("admin_referral_save", { _enabled: f.enabled, _plan_ids: f.plans, _reason: reason }); setDraft(null); },
          })}>Salvar configuração</Button>
        : <p className="text-xs text-muted-foreground">Somente o administrador principal altera a configuração.</p>}
    </section>
  );
}

function ReferralList({ onConfirm, reload }: { onConfirm: (c: Confirm) => void; reload: () => void }) {
  const [f, setF] = useState({ store: "all", from: "", to: "", status: "all" });
  const stores = useQuery({ queryKey: ["admin-stores"], queryFn: () => rpc<Array<{ id: string; name: string }>>("admin_stores", {}) });
  const { data = [], error, isLoading, refetch } = useQuery({
    queryKey: ["admin-referrals", f],
    queryFn: () => rpc<Row[]>("admin_referrals", { _store_id: f.store === "all" ? null : f.store, _from: f.from || null, _to: f.to || null, _status: f.status === "all" ? null : f.status }),
  });
  return (
    <section className="space-y-3">
      <h2 className="font-semibold">Indicações</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-1"><Label>Loja</Label>
          <Select value={f.store} onValueChange={(v) => setF({ ...f, store: v })}><SelectTrigger aria-label="Loja"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">Todas</SelectItem>{(stores.data ?? []).map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent></Select></div>
        <div className="space-y-1"><Label>Status</Label>
          <Select value={f.status} onValueChange={(v) => setF({ ...f, status: v })}><SelectTrigger aria-label="Status"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">Todos</SelectItem><SelectItem value="pendencias">Com pendência ou falha</SelectItem>
              {Object.entries({ ...REFERRAL_LABEL, ...REWARD_LABEL }).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent></Select></div>
        <div className="space-y-1"><Label htmlFor="ref-from">Cadastro de</Label><Input id="ref-from" type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></div>
        <div className="space-y-1"><Label htmlFor="ref-to">até</Label><Input id="ref-to" type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></div>
      </div>
      {error ? <LoadError error={error} onRetry={() => void refetch()} /> : isLoading ? <p role="status" className="text-sm text-muted-foreground">Carregando…</p> : (
        <ul className="divide-y rounded-xl border bg-card text-sm">
          {data.length === 0 && <li className="p-4 text-muted-foreground">Nenhuma indicação neste filtro.</li>}
          {data.map((r) => <ReferralItem key={r.id} r={r} onConfirm={onConfirm} reload={reload} />)}
        </ul>
      )}
    </section>
  );
}

function ReferralItem({ r, onConfirm, reload }: { r: Row; onConfirm: (c: Confirm) => void; reload: () => void }) {
  const w = r.reward;
  const provisioning = !!w?.phone_id && (w.status === "processando" || (w.status === "em_analise" && w.before === "processando"));

  // Mesma função da aba MDM: exige o contexto da loja e só confirma com o identificador do fornecedor.
  async function phone(status: "gerenciado" | "falha") {
    if (!w?.phone_id || !(await ensureStoreContext(r.referrer_id, r.referrer))) return;
    const device = status === "gerenciado" ? window.prompt("ID do aparelho no painel do fornecedor de MDM (obrigatório):")?.trim() : "";
    if (status === "gerenciado" && !device) return;
    const reason = window.prompt(status === "gerenciado" ? "O que você conferiu no fornecedor?" : "Por que a ativação falhou? A loja vê este motivo.")?.trim();
    if (!reason) return;
    try {
      await rpc("mdm_admin_phone_status", { _phone_id: w.phone_id, _status: status, _data: device ? { provider_device_id: device } : {}, _reason: reason });
      toast.success(status === "gerenciado" ? "Licença ativada: 12 meses a partir de agora." : "Falha registrada. A loja pode tentar de novo.");
      reload();
    } catch (e) { toast.error((e as Error).message); }
  }

  return (
    <li className="space-y-2 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="font-medium">{r.referrer} <span className="font-normal text-muted-foreground">indicou</span> {r.referred}</p>
        <div className="flex flex-wrap items-center gap-2"><span>{REFERRAL_LABEL[r.status]}</span><RewardBadge status={w?.status ?? null} /></div>
      </div>
      {r.issue && <p className="text-destructive">{ISSUE_LABEL[r.issue] ?? r.issue}</p>}
      {w?.status === "em_analise" && w.review_reason && <p><b>Em análise:</b> {REVIEW_LABEL[w.review_reason] ?? w.review_reason}{w.before ? `. Se aprovada, volta para "${REWARD_LABEL[w.before]}".` : "."}</p>}
      {provisioning && <p><b>Aguardando provisionamento:</b> {w?.phone} · final {w?.phone_hint}. Não há fornecedor de MDM com ativação integrada: inscreva o aparelho no painel do fornecedor e confirme aqui com o ID dele.</p>}
      <p className="text-muted-foreground">
        Cadastro {formatDateTime(r.created_at)} · visita ao link {formatDateTime(r.visited_at)} · {r.payment
          ? `pagamento ${(PAYMENT_LABEL[r.payment.status] ?? r.payment.status).toLowerCase()}${r.payment.amount != null ? ` de ${formatBRL(r.payment.amount)}` : ""}${r.payment.paid_at ? ` em ${formatDate(r.payment.paid_at)}` : ""}, ${r.payment.plan ?? "sem plano"}, ${r.payment.source === "manual" ? "registro manual" : r.payment.provider} (${r.payment.reference})`
          : "sem pagamento"}
        {w ? ` · regra v${w.rule_version}, concedida em ${formatDate(w.granted_at)}` : ""}
        {w?.expires_at ? ` · ativa de ${formatDate(w.activated_at)} a ${formatDate(w.expires_at)}, aparelho ${w.provider_device_id}` : ""}
      </p>
      <div className="flex flex-wrap gap-2">
        {provisioning && <><Button size="sm" onClick={() => void phone("gerenciado")}>Confirmar no fornecedor</Button><Button size="sm" variant="outline" onClick={() => void phone("falha")}>Registrar falha</Button></>}
        {!w && <Button size="sm" variant="outline" onClick={() => onConfirm({ title: "Reprocessar indicação", description: "Reavalia os pagamentos confirmados desta loja com a regra atual. Nunca cria uma segunda recompensa.",
          run: async (reason) => { const res = await rpc<string>("admin_referral_reprocess", { _referral_id: r.id, _reason: reason }); return RESULT[res] ?? `Não concedida: ${ISSUE_LABEL[res] ?? res}.`; } })}>Reprocessar</Button>}
        {w?.status === "em_analise" && <Button size="sm" onClick={() => onConfirm({ title: "Aprovar recompensa", description: `${r.referrer} mantém a licença ganha pela indicação de ${r.referred}.`, run: async (reason) => { await rpc("admin_referral_decide", { _reward_id: w.id, _approve: true, _reason: reason }); } })}>Aprovar</Button>}
        {w && w.status !== "revogada" && <Button size="sm" variant="outline" onClick={() => onConfirm({ title: "Revogar recompensa", description: `${r.referrer} perde esta licença. Nenhum comando é enviado ao aparelho.`, destructive: true, run: async (reason) => { await rpc("admin_referral_decide", { _reward_id: w.id, _approve: false, _reason: reason }); } })}>Revogar</Button>}
      </div>
      {r.events.length > 0 && (
        <details className="text-muted-foreground"><summary className="cursor-pointer">Eventos ({r.events.length})</summary>
          <ul className="mt-1 space-y-0.5">{r.events.map((e, i) => <li key={i}>{formatDateTime(e.at)} · {e.kind.replaceAll("_", " ")}{e.detail ? ` · ${e.detail.replaceAll("_", " ")}` : ""}</li>)}</ul></details>
      )}
    </li>
  );
}
