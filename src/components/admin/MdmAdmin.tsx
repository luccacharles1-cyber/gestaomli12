import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { priceLabel } from "@/lib/mdm-packages";
import { formatBRL, parseBRLToCents } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/format";
import { mdmServerStatus, mdmSyncDevices } from "@/lib/mdm.functions";
import { MdmAsaas } from "@/components/admin/MdmAsaas";
import { StoreContextGate, ensureStoreContext } from "@/components/admin/StoreContext";
import {
  PAYMENT_LABEL,
  REQUEST_LABEL,
  REQUEST_STATUS_LABEL,
  STATUS_LABEL,
  type MdmPayment,
  type MdmPlan,
  type MdmRequest,
  type MdmSettings,
  type MdmSubscription,
} from "@/lib/mdm";

// Administração do MDM (somente administrador da plataforma; o banco confere com require_platform_admin).
type Db = {
  from: (t: string) => any;
  rpc: (
    fn: string,
    a?: Record<string, unknown>,
  ) => Promise<{ data: any; error: { message: string } | null }>;
}; // eslint-disable-line @typescript-eslint/no-explicit-any
const db = supabase as unknown as Db;
type Sub = MdmSubscription & { store_name: string };
type Req = MdmRequest & { store_name: string };
type Overview = {
  subscriptions: Sub[];
  requests: Req[];
  payments: MdmPayment[];
  history: Array<{
    store_id: string | null;
    action: string;
    reason: string | null;
    created_at: string;
    actor: string | null;
  }>;
};
const day = (d: string | null | undefined) =>
  d ? formatDate(d.length === 10 ? `${d}T12:00:00` : d) : "—";

export function MdmAdmin() {
  const [tab, setTab] = useState<
    "contratacoes" | "solicitacoes" | "planos" | "config" | "historico"
  >("contratacoes");
  const status = useServerFn(mdmServerStatus);
  const { data: server } = useQuery({ queryKey: ["mdm-server"], queryFn: () => status() });
  const tabs = {
    contratacoes: "Contratações",
    solicitacoes: "Solicitações",
    planos: "Planos",
    config: "Configuração",
    historico: "Histórico",
  } as const;
  return (
    <div className="space-y-4">
      <div className="rounded-xl border bg-card p-3 text-sm">
        <p>
          Pagamento online: <b>{server?.checkout ? "integrado" : "não integrado"}</b> · Webhook de
          pagamento: <b>{server?.paymentWebhook ? "configurado" : "não configurado"}</b> ·
          Fornecedor de MDM: <b>{server?.vendor ?? "não integrado"}</b>
        </p>
        {!server?.checkout && (
          <p className="mt-1 text-muted-foreground">
            Para receber os pacotes pelo Asaas, conecte em Configuração. Sem pagamento integrado, cada contratação chega como solicitação para atendimento
            manual: confirme o pagamento aqui com a referência e só depois ative.
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
        {(Object.keys(tabs) as Array<keyof typeof tabs>).map((k) => (
          <Button
            key={k}
            size="sm"
            variant={tab === k ? "default" : "outline"}
            onClick={() => setTab(k)}
          >
            {tabs[k]}
          </Button>
        ))}
      </div>
      {tab === "config" ? (
        <div className="space-y-4">
          <MdmAsaas />
          <Settings />
        </div>
      ) : tab === "planos" ? (
        <Plans />
      ) : (
        <OverviewTabs tab={tab} vendor={!!server?.vendor} />
      )}
    </div>
  );
}

function useOverview() {
  return useQuery({
    queryKey: ["mdm-admin"],
    queryFn: async () => {
      const r = await db.rpc("mdm_admin_overview");
      if (r.error) throw new Error(r.error.message);
      return r.data as Overview;
    },
  });
}

function OverviewTabs({
  tab,
  vendor,
}: {
  tab: "contratacoes" | "solicitacoes" | "historico";
  vendor: boolean;
}) {
  const { data, isLoading, error } = useOverview();
  const [open, setOpen] = useState<string | null>(null);
  if (isLoading) return <p className="text-sm text-muted-foreground">Carregando…</p>;
  if (error || !data)
    return <p className="text-sm text-destructive">{(error as Error)?.message}</p>;
  if (tab === "historico")
    return (
      <ul className="divide-y rounded-xl border bg-card text-sm">
        {data.history.length === 0 && <li className="p-4 text-muted-foreground">Sem registros.</li>}
        {data.history.map((h, i) => (
          <li key={i} className="p-3">
            <b>{h.action.replace(/^mdm_/, "").replaceAll("_", " ")}</b> ·{" "}
            {formatDateTime(h.created_at)} · {h.actor ?? "—"}
            {h.store_id
              ? ` · ${data.subscriptions.find((s) => s.store_id === h.store_id)?.store_name ?? "loja"}`
              : ""}
            {h.reason && <p className="text-muted-foreground">{h.reason}</p>}
          </li>
        ))}
      </ul>
    );
  if (tab === "solicitacoes") return <Requests data={data} />;
  const sel = data.subscriptions.find((s) => s.id === open);
  return (
    <>
      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-muted-foreground">
            <tr className="border-b">
              <th className="p-3">Loja</th>
              <th className="p-3">Plano</th>
              <th className="p-3">Valor</th>
              <th className="p-3">Pagamento</th>
              <th className="p-3">Situação</th>
              <th className="p-3">Aparelhos</th>
              <th className="p-3">Pedido em</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {data.subscriptions.length === 0 && (
              <tr>
                <td colSpan={7} className="p-4 text-muted-foreground">
                  Nenhuma contratação.
                </td>
              </tr>
            )}
            {data.subscriptions.map((s) => (
              <tr
                key={s.id}
                className="cursor-pointer hover:bg-muted/50"
                onClick={() => setOpen(s.id)}
              >
                <td className="p-3 font-medium">{s.store_name}</td>
                <td className="p-3">{s.plan_name}</td>
                <td className="p-3">{priceLabel(s.monthly_price, s.term_months)}</td>
                <td className="p-3">{PAYMENT_LABEL[s.payment_status]}</td>
                <td className="p-3">
                  <Badge
                    variant={
                      s.status === "ativa"
                        ? "secondary"
                        : s.status === "cancelada" || s.status === "recusada"
                          ? "outline"
                          : "default"
                    }
                  >
                    {STATUS_LABEL[s.status]}
                  </Badge>
                </td>
                <td className="p-3">
                  {s.devices_enrolled == null ? "sem dado" : s.devices_enrolled} / {s.device_limit}
                </td>
                <td className="p-3">{formatDate(s.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sel && (
        <SubDetail
          sub={sel}
          payments={data.payments.filter((p) => p.subscription_id === sel.id)}
          vendor={vendor}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

const ACTIONS = {
  confirmar_pagamento: "Confirmar pagamento",
  vincular_organizacao: "Vincular organização no fornecedor",
  informar_aparelhos: "Informar aparelhos vinculados",
  proxima_cobranca: "Definir próxima cobrança",
  ativar: "Confirmar ativação",
  recusar: "Recusar contratação",
  encerrar: "Encerrar assinatura",
} as const;
type Action = keyof typeof ACTIONS;
function allowed(s: MdmSubscription): Action[] {
  const out: Action[] = [];
  if (s.status === "solicitada" || s.status === "aguardando_pagamento")
    out.push("confirmar_pagamento");
  if (s.status !== "cancelada" && s.status !== "recusada")
    out.push("vincular_organizacao", "informar_aparelhos", "proxima_cobranca");
  if (s.status === "aguardando_ativacao") out.push("ativar");
  if (
    s.status === "solicitada" ||
    s.status === "aguardando_pagamento" ||
    s.status === "aguardando_ativacao"
  )
    out.push("recusar");
  if (s.status === "ativa" || s.status === "cancelamento_solicitado") out.push("encerrar");
  return out;
}

function SubDetail({
  sub,
  payments,
  vendor,
  onClose,
}: {
  sub: Sub;
  payments: MdmPayment[];
  vendor: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const sync = useServerFn(mdmSyncDevices);
  const [action, setAction] = useState<Action | null>(null);
  const [f, setF] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["mdm-admin"] });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!action || busy) return;
    if (!window.confirm(`Confirmar "${ACTIONS[action]}" para ${sub.store_name}?`)) return;
    const data: Record<string, unknown> = { ...f };
    if (action === "confirmar_pagamento" && f["amount"]) {
      const c = parseBRLToCents(f["amount"]);
      if (c == null) {
        toast.error("Valor inválido.");
        return;
      }
      data["amount"] = (c / 100).toFixed(2);
    }
    setBusy(true);
    const r = await db.rpc("mdm_admin_action", {
      _subscription_id: sub.id,
      _action: action,
      _data: data,
      _reason: reason,
    });
    setBusy(false);
    if (r.error) {
      toast.error(r.error.message);
      return;
    }
    toast.success("Registrado no histórico.");
    setAction(null);
    setF({});
    setReason("");
    refresh();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{sub.store_name} · MDM</DialogTitle>
        </DialogHeader>
        <StoreContextGate storeId={sub.store_id} storeName={sub.store_name} onCancel={onClose}>
        <div className="space-y-4 text-sm">
          <div className="grid gap-1 rounded-lg border p-3 sm:grid-cols-2">
            <p>
              Plano: <b>{sub.plan_name}</b> ({sub.device_limit} aparelhos)
            </p>
            <p>
              Valor contratado: <b>{priceLabel(sub.monthly_price, sub.term_months)}</b>{sub.pay_method ? ` · ${sub.pay_method === "pix" ? "Pix" : "Cartão"}` : ""}
            </p>
            <p>
              Situação: <b>{STATUS_LABEL[sub.status]}</b>
            </p>
            <p>
              Pagamento: <b>{PAYMENT_LABEL[sub.payment_status]}</b> (
              {sub.payment_mode === "manual" ? "atendimento manual" : "provedor"})
            </p>
            <p>
              Aparelhos: {sub.devices_enrolled ?? "aguardando sincronização"}
              {sub.devices_synced_at
                ? ` (${sub.devices_source}, ${formatDateTime(sub.devices_synced_at)})`
                : ""}
            </p>
            <p>Próxima cobrança: {day(sub.next_charge_date)}</p>
            <p>Organização no fornecedor: {sub.provider_org_id ?? "—"}</p>
            <p>
              {sub.terms_accepted_at ? `Termos aceitos: v${sub.terms_version} em ${formatDateTime(sub.terms_accepted_at)}` : "Contratação ainda não concluída (termos não aceitos)"}
            </p>
            {sub.cancel_effective_date && (
              <p>Encerramento previsto: {day(sub.cancel_effective_date)}</p>
            )}
            {sub.status_note && <p className="sm:col-span-2">Observação: {sub.status_note}</p>}
          </div>
          <div className="rounded-lg border p-3">
            <p className="mb-1 font-medium">Contato informado na contratação</p>
            {Object.keys(sub.contact ?? {}).length === 0 ? (
              <p className="text-muted-foreground">Dados do cadastro da loja.</p>
            ) : (
              <ul>
                {Object.entries(sub.contact).map(([k, v]) => (
                  <li key={k}>
                    {k.replace("_", " ")}: {v}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {allowed(sub).map((a) => (
              <Button
                key={a}
                size="sm"
                variant={
                  a === "recusar" || a === "encerrar"
                    ? "destructive"
                    : a === "ativar"
                      ? "default"
                      : "outline"
                }
                onClick={() => {
                  setAction(a);
                  setF({});
                }}
              >
                {ACTIONS[a]}
              </Button>
            ))}
            {sub.status !== "cancelada" && sub.status !== "recusada" && (
              <Button
                size="sm"
                variant="outline"
                disabled={!vendor}
                title={vendor ? undefined : "Nenhum fornecedor integrado"}
                onClick={async () => {
                  try {
                    const r = await sync({ data: { subscriptionId: sub.id } });
                    toast.success(`${r.devices} aparelho(s) vinculados.`);
                    refresh();
                  } catch (e) {
                    toast.error((e as Error).message);
                  }
                }}
              >
                Sincronizar com o fornecedor
              </Button>
            )}
          </div>
          {action && (
            <form onSubmit={submit} className="space-y-2 rounded-lg border p-3">
              <p className="font-medium">{ACTIONS[action]}</p>
              {action === "confirmar_pagamento" && (
                <>
                  <p className="text-xs text-muted-foreground">
                    Só confirme depois de ver o pagamento creditado. A assinatura vai para
                    "Aguardando ativação", não para "Ativa".
                  </p>
                  <Field
                    label="Referência do pagamento *"
                    k="reference"
                    f={f}
                    setF={setF}
                    required
                  />
                  <Field
                    label={`Valor (padrão ${formatBRL(sub.monthly_price)})`}
                    k="amount"
                    f={f}
                    setF={setF}
                  />
                  <Field
                    label="Pago até (próxima cobrança)"
                    k="period_end"
                    f={f}
                    setF={setF}
                    type="date"
                  />
                </>
              )}
              {(action === "vincular_organizacao" || action === "ativar") && (
                <>
                  <Field
                    label={`Identificador da organização no fornecedor${action === "vincular_organizacao" ? " *" : ""}`}
                    k="provider_org_id"
                    f={f}
                    setF={setF}
                    required={action === "vincular_organizacao"}
                    placeholder={sub.provider_org_id ?? ""}
                  />
                  {action === "vincular_organizacao" && (
                    <>
                      <Field
                        label="Cliente no provedor de pagamento"
                        k="provider_customer_id"
                        f={f}
                        setF={setF}
                      />
                      <Field
                        label="Assinatura no provedor de pagamento"
                        k="provider_subscription_id"
                        f={f}
                        setF={setF}
                      />
                    </>
                  )}
                  {action === "ativar" && (
                    <p className="text-xs text-muted-foreground">
                      Confirme só depois que o fornecedor concluiu o provisionamento desta loja.
                    </p>
                  )}
                </>
              )}
              {action === "informar_aparelhos" && (
                <>
                  <Field
                    label="Aparelhos vinculados (conferido no painel do fornecedor) *"
                    k="devices_enrolled"
                    f={f}
                    setF={setF}
                    required
                    type="number"
                  />
                </>
              )}
              {action === "proxima_cobranca" && (
                <Field
                  label="Próxima cobrança"
                  k="next_charge_date"
                  f={f}
                  setF={setF}
                  type="date"
                />
              )}
              {action === "encerrar" && (
                <>
                  <Field
                    label="Data de encerramento"
                    k="effective_date"
                    f={f}
                    setF={setF}
                    type="date"
                    placeholder={sub.cancel_effective_date ?? ""}
                  />
                  <p className="text-xs text-muted-foreground">
                    Encerrar não remove perfis nem envia comandos aos aparelhos. Combine com a loja
                    a desvinculação.
                  </p>
                </>
              )}
              <div className="space-y-1">
                <Label>Motivo *</Label>
                <Textarea required value={reason} onChange={(e) => setReason(e.target.value)} />
              </div>
              <div className="flex gap-2">
                <Button disabled={busy}>Confirmar</Button>
                <Button type="button" variant="ghost" onClick={() => setAction(null)}>
                  Cancelar
                </Button>
              </div>
            </form>
          )}
          <AdminBilling sub={sub} payments={payments} />
          <AdminPhones sub={sub} />
        </div>
        </StoreContextGate>
      </DialogContent>
    </Dialog>
  );
}

function Field({
  label,
  k,
  f,
  setF,
  required,
  type,
  placeholder,
}: {
  label: string;
  k: string;
  f: Record<string, string>;
  setF: (v: Record<string, string>) => void;
  required?: boolean;
  type?: string;
  placeholder?: string;
}) {
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      <Input
        required={required}
        type={type ?? "text"}
        placeholder={placeholder}
        value={f[k] ?? ""}
        onChange={(e) => setF({ ...f, [k]: e.target.value })}
      />
    </div>
  );
}

function Requests({ data }: { data: Overview }) {
  const qc = useQueryClient();
  const [showAll, setShowAll] = useState(false);
  const list = data.requests.filter((r) => showAll || r.status === "aberta");
  async function resolve(r: Req, approve: boolean) {
    if (!(await ensureStoreContext(r.store_id, r.store_name))) return;
    const note = window.prompt(approve ? "Motivo / observação para aprovar:" : "Motivo da recusa:");
    if (!note?.trim()) return;
    const res = await db.rpc("mdm_admin_resolve_request", {
      _request_id: r.id,
      _approve: approve,
      _note: note,
    });
    if (res.error) {
      toast.error(res.error.message);
      return;
    }
    toast.success("Registrado.");
    qc.invalidateQueries({ queryKey: ["mdm-admin"] });
  }
  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-sm">
        <Switch checked={showAll} onCheckedChange={setShowAll} />
        Mostrar concluídas e recusadas
      </label>
      <ul className="divide-y rounded-xl border bg-card text-sm">
        {list.length === 0 && (
          <li className="p-4 text-muted-foreground">
            Nenhuma solicitação {showAll ? "" : "em aberto"}.
          </li>
        )}
        {list.map((r) => (
          <li key={r.id} className="flex flex-wrap items-start gap-3 p-3">
            <div className="min-w-0 flex-1">
              <p>
                <b>{r.store_name}</b> · {REQUEST_LABEL[r.kind]} · {REQUEST_STATUS_LABEL[r.status]} ·{" "}
                {formatDateTime(r.created_at)}
              </p>
              {r.kind === "proposta" && (
                <p className="text-muted-foreground">
                  {r.desired_devices
                    ? `${r.desired_devices} aparelhos`
                    : "Quantidade não informada"}
                </p>
              )}
              {r.to_limit != null && (
                <p className="text-muted-foreground">
                  {r.from_limit ? `${r.from_limit} → ` : ""}
                  {r.to_limit} aparelhos · {/\d+ meses$/.test(r.to_plan_name ?? "") ? `${formatBRL(r.to_price)} · ${r.to_plan_name}` : `${formatBRL(r.to_price)}/mês`}
                </p>
              )}
              {r.effective_note && (
                <p className="text-xs text-muted-foreground">{r.effective_note}</p>
              )}
              {r.message && <p className="mt-1">“{r.message}”</p>}
              {r.resolution_note && (
                <p className="text-xs text-muted-foreground">Decisão: {r.resolution_note}</p>
              )}
            </div>
            {r.status === "aberta" && r.kind !== "contratacao" && (
              <div className="flex gap-2">
                {r.kind !== "cancelamento" && (
                  <Button size="sm" onClick={() => resolve(r, true)}>
                    {r.kind === "proposta" ? "Marcar respondida" : "Aprovar"}
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => resolve(r, false)}>
                  {r.kind === "cancelamento" ? "Recusar pedido" : "Recusar"}
                </Button>
              </div>
            )}
            {r.status === "aberta" && r.kind === "contratacao" && (
              <p className="text-xs text-muted-foreground">
                Conclui pela ativação em Contratações.
              </p>
            )}
            {r.status === "aberta" && r.kind === "cancelamento" && (
              <p className="w-full text-xs text-muted-foreground">
                Para concluir, use “Encerrar assinatura” em Contratações na data prevista.
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Plans() {
  const qc = useQueryClient();
  const { data = [] } = useQuery({
    queryKey: ["mdm-admin-plans"],
    queryFn: async () => {
      const r = await db.from("mdm_plans").select("*").order("sort").order("device_limit");
      if (r.error) throw new Error(r.error.message);
      return r.data as MdmPlan[];
    },
  });
  const [edit, setEdit] = useState<MdmPlan | "new" | null>(null);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Planos novos nascem inativos. Contratos existentes guardam o limite e o valor da época —
          mudar o plano não altera assinaturas.
        </p>
        <Button size="sm" onClick={() => setEdit("new")}>
          Novo plano
        </Button>
      </div>
      <ul className="divide-y rounded-xl border bg-card text-sm">
        {data.length === 0 && (
          <li className="p-4 text-muted-foreground">
            Nenhum plano cadastrado. Nenhum preço foi definido automaticamente; o lojista vê apenas
            a opção de pedir proposta.
          </li>
        )}
        {data.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-3 p-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium">
                {p.name}
                {p.recommended && (
                  <Badge className="ml-2" variant="secondary">
                    Recomendado
                  </Badge>
                )}
                {p.is_custom && (
                  <Badge className="ml-2" variant="outline">
                    Falar com a equipe
                  </Badge>
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                {p.is_custom
                  ? `Consultar valor${p.device_limit ? ` · ${p.device_limit} aparelhos` : ""}`
                  : `${p.device_limit} aparelhos · ${priceLabel(p.monthly_price, p.term_months)} · ${formatBRL(Math.round((Number(p.monthly_price) * 100) / (p.device_limit ?? 1)) / 100)} por aparelho`}
              </p>
            </div>
            <Badge variant={p.active ? "secondary" : "outline"}>
              {p.active ? "Ativo" : "Inativo"}
            </Badge>
            <Button size="sm" variant="outline" onClick={() => setEdit(p)}>
              Editar
            </Button>
          </li>
        ))}
      </ul>
      {edit && (
        <PlanDialog
          plan={edit === "new" ? null : edit}
          onClose={() => {
            setEdit(null);
            qc.invalidateQueries({ queryKey: ["mdm-admin-plans"] });
          }}
        />
      )}
    </div>
  );
}

function PlanDialog({ plan, onClose }: { plan: MdmPlan | null; onClose: () => void }) {
  const [f, setF] = useState({
    name: plan?.name ?? "",
    device_limit: plan?.device_limit?.toString() ?? "",
    price: plan?.monthly_price != null ? String(plan.monthly_price).replace(".", ",") : "",
    description: plan?.description ?? "",
    benefits: (plan?.benefits ?? []).join("\n"),
    is_custom: plan?.is_custom ?? false,
    recommended: plan?.recommended ?? false,
    active: plan?.active ?? false,
    sort: plan?.sort?.toString() ?? "0",
  });
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const cents = f.is_custom ? null : parseBRLToCents(f.price);
    if (!f.is_custom && (cents == null || cents <= 0)) {
      toast.error("Informe o valor mensal.");
      return;
    }
    if (!f.is_custom && !(Number(f.device_limit) > 0)) {
      toast.error("Informe o limite de aparelhos.");
      return;
    }
    setBusy(true);
    const r = await db.rpc("mdm_admin_save_plan", {
      _id: plan?.id ?? null,
      _data: {
        name: f.name,
        device_limit: f.device_limit ? Number(f.device_limit) : null,
        monthly_price: cents != null ? (cents / 100).toFixed(2) : null,
        description: f.description,
        benefits: f.benefits.split("\n"),
        is_custom: f.is_custom,
        recommended: f.recommended,
        active: f.active,
        sort: Number(f.sort) || 0,
      },
    });
    setBusy(false);
    if (r.error) {
      toast.error(r.error.message);
      return;
    }
    toast.success("Plano salvo.");
    onClose();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{plan ? "Editar plano" : "Novo plano"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3 text-sm">
          <div className="space-y-1">
            <Label>Nome *</Label>
            <Input
              required
              maxLength={80}
              value={f.name}
              onChange={(e) => setF({ ...f, name: e.target.value })}
            />
          </div>
          <label className="flex items-center gap-2">
            <Checkbox
              checked={f.is_custom}
              onCheckedChange={(v) => setF({ ...f, is_custom: v === true })}
            />
            Plano personalizado (“Falar com a equipe”, sem valor publicado)
          </label>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label>Aparelhos incluídos{f.is_custom ? " (opcional)" : " *"}</Label>
              <Input
                inputMode="numeric"
                value={f.device_limit}
                onChange={(e) => setF({ ...f, device_limit: e.target.value.replace(/\D/g, "") })}
              />
            </div>
            {!f.is_custom && (
              <div className="space-y-1">
                <Label>{plan?.term_months ? `Total por ${plan.term_months} meses (R$) *` : "Valor mensal (R$) *"}</Label>
                <Input
                  inputMode="decimal"
                  value={f.price}
                  onChange={(e) => setF({ ...f, price: e.target.value })}
                />
              </div>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {f.is_custom
              ? "Aparece com “Consultar valor” e o botão “Falar com a equipe”."
              : `Valor por aparelho calculado automaticamente${Number(f.device_limit) > 0 && parseBRLToCents(f.price) ? `: ${formatBRL(Math.round((parseBRLToCents(f.price) ?? 0) / Number(f.device_limit)) / 100)}/aparelho` : "."}`}{" "}
            Aparelhos = telefones gerenciados, não linhas ou chips.
          </p>
          <div className="space-y-1">
            <Label>Descrição</Label>
            <Textarea
              value={f.description}
              onChange={(e) => setF({ ...f, description: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label>Benefícios (um por linha)</Label>
            <Textarea
              rows={4}
              value={f.benefits}
              onChange={(e) => setF({ ...f, benefits: e.target.value })}
            />
            <p className="text-xs text-muted-foreground">
              Liste só recursos confirmados com o fornecedor contratado.
            </p>
          </div>
          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2">
              <Switch checked={f.active} onCheckedChange={(v) => setF({ ...f, active: v })} />
              Ativo (visível para as lojas)
            </label>
            <label className="flex items-center gap-2">
              <Switch
                checked={f.recommended}
                onCheckedChange={(v) => setF({ ...f, recommended: v })}
              />
              Recomendado
            </label>
          </div>
          <div className="w-32 space-y-1">
            <Label>Ordem</Label>
            <Input
              inputMode="numeric"
              value={f.sort}
              onChange={(e) => setF({ ...f, sort: e.target.value.replace(/[^\d-]/g, "") })}
            />
          </div>
          <div className="flex gap-2">
            <Button disabled={busy}>Salvar</Button>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancelar
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Settings() {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["mdm-admin-settings"],
    queryFn: async () => {
      const r = await db.from("mdm_settings").select("*").eq("id", 1).maybeSingle();
      if (r.error) throw new Error(r.error.message);
      return r.data as MdmSettings;
    },
  });
  const [f, setF] = useState<Record<string, string | boolean>>({});
  useEffect(() => {
    if (data)
      setF({
        headline: data.headline ?? "",
        intro: data.intro ?? "",
        benefits: data.benefits.join("\n"),
        provider_name: data.provider_name ?? "",
        provider_resale_confirmed: data.provider_resale_confirmed,
        terms_text: data.terms_text ?? "",
        terms_version: data.terms_version ?? "",
        support_label: data.support_label ?? "",
        support_url: data.support_url ?? "",
        activation_guide: data.activation_guide ?? "",
        change_rule: data.change_rule,
        cancel_notice_days: String(data.cancel_notice_days),
      });
  }, [data]);
  const [busy, setBusy] = useState(false);
  const t = (k: string) => (f[k] as string) ?? "";
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await db.rpc("mdm_admin_save_settings", {
      _data: {
        ...f,
        benefits: t("benefits").split("\n"),
        cancel_notice_days: Number(t("cancel_notice_days")) || 0,
      },
    });
    setBusy(false);
    if (r.error) {
      toast.error(r.error.message);
      return;
    }
    toast.success("Configuração salva.");
    qc.invalidateQueries({ queryKey: ["mdm-admin-settings"] });
  }
  if (!data) return <p className="text-sm text-muted-foreground">Carregando…</p>;
  const area = (k: string, label: string, hint?: string, rows = 3) => (
    <div className="space-y-1">
      <Label>{label}</Label>
      <Textarea rows={rows} value={t(k)} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
  const input = (k: string, label: string, hint?: string) => (
    <div className="space-y-1">
      <Label>{label}</Label>
      <Input value={t(k)} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
  return (
    <form onSubmit={save} className="space-y-4 rounded-xl border bg-card p-4 text-sm">
      <p className="font-semibold">Fornecedor</p>
      {input(
        "provider_name",
        "Fornecedor de MDM contratado",
        "Interno: não aparece para o lojista.",
      )}
      <label className="flex items-start gap-2">
        <Checkbox
          checked={f["provider_resale_confirmed"] === true}
          onCheckedChange={(v) => setF({ ...f, provider_resale_confirmed: v === true })}
          className="mt-0.5"
        />
        <span>
          Confirmei por escrito que o fornecedor permite a revenda e o uso pretendido (inclusive
          locação a clientes externos, se for o caso).
        </span>
      </label>
      <p className="font-semibold">Página comercial</p>
      {input("headline", "Título (vazio = padrão)")}
      {area("intro", "Descrição (vazio = padrão)")}
      {area(
        "benefits",
        "Benefícios (um por linha)",
        "Só recursos confirmados para o fornecedor contratado. Não prometa bloqueio, localização ou outros recursos sem validar.",
        5,
      )}
      <p className="font-semibold">Termos do serviço</p>
      {input(
        "terms_version",
        "Versão dos termos",
        "Ao mudar o texto, mude a versão. Sem termos publicados, as lojas só podem pedir proposta.",
      )}
      {area("terms_text", "Texto dos termos", undefined, 8)}
      <p className="font-semibold">Suporte e ativação</p>
      {input("support_label", "Rótulo do botão de suporte")}
      {input("support_url", "Link do suporte (https:// ou mailto:)")}
      {area(
        "activation_guide",
        "Orientações de ativação e vinculação",
        "Publique só depois de confirmar o fluxo do fornecedor (supervisão, inscrição e se é preciso apagar o aparelho).",
        6,
      )}
      <p className="font-semibold">Regras comerciais</p>
      {area(
        "change_rule",
        "Quando valem as mudanças de plano",
        "Sem regra de cobrança proporcional configurada, não prometa proporcional.",
      )}
      <div className="w-48 space-y-1">
        <Label>Aviso para cancelamento (dias)</Label>
        <Input
          inputMode="numeric"
          value={t("cancel_notice_days")}
          onChange={(e) => setF({ ...f, cancel_notice_days: e.target.value.replace(/\D/g, "") })}
        />
        <p className="text-xs text-muted-foreground">
          Usado quando não há próxima cobrança informada.
        </p>
      </div>
      <Button disabled={busy}>{busy ? "Salvando…" : "Salvar configuração"}</Button>
    </form>
  );
}

// Faturas manuais do serviço MDM (enquanto não há provedor de pagamento).
function AdminBilling({ sub, payments }: { sub: Sub; payments: MdmPayment[] }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ amount: "", due_date: "", period_end: "" });
  const [busy, setBusy] = useState(false);
  async function run(action: string, data: Record<string, unknown>, question: string) {
    const reason = window.prompt(question);
    if (!reason?.trim()) return;
    setBusy(true);
    const r = await db.rpc("mdm_admin_billing", { _subscription_id: sub.id, _action: action, _data: data, _reason: reason });
    setBusy(false);
    if (r.error) { toast.error(r.error.message); return; }
    toast.success("Registrado no histórico.");
    setF({ amount: "", due_date: "", period_end: "" });
    qc.invalidateQueries({ queryKey: ["mdm-admin"] });
  }
  const cents = f.amount ? parseBRLToCents(f.amount) : null;
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <p className="font-medium">Faturas do MDM</p>
      {payments.length === 0 ? <p className="text-muted-foreground">Nenhuma.</p> : (
        <ul className="divide-y">
          {payments.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
              <span>{p.due_date ? `Venc. ${day(p.due_date)}` : formatDate(p.paid_at ?? p.created_at)} · {p.amount != null ? formatBRL(p.amount) : "—"} · <b>{p.status}</b> · {p.source}{p.note ? ` · ${p.note}` : ""}</span>
              {p.status === "pendente" && p.source === "manual" && (
                <span className="flex gap-1">
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => {
                    const reference = window.prompt("Referência do pagamento recebido (ex.: ID do PIX):");
                    if (!reference?.trim()) return;
                    const receipt = window.prompt("Link https do comprovante (opcional):") ?? "";
                    run("baixar_cobranca", { payment_id: p.id, reference, receipt_url: receipt }, "Motivo / observação da baixa:");
                  }}>Dar baixa</Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => run("cancelar_cobranca", { payment_id: p.id }, "Motivo do cancelamento da cobrança:")}>Cancelar</Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-2 sm:grid-cols-4">
        <Input placeholder={`Valor (padrão ${formatBRL(sub.monthly_price)})`} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        <Input type="date" title="Vencimento" value={f.due_date} onChange={(e) => setF({ ...f, due_date: e.target.value })} />
        <Input type="date" title="Referente até" value={f.period_end} onChange={(e) => setF({ ...f, period_end: e.target.value })} />
        <Button size="sm" disabled={busy || !f.due_date || (!!f.amount && cents == null)}
          onClick={() => run("lancar_cobranca", { amount: cents != null ? (cents / 100).toFixed(2) : "", due_date: f.due_date, period_end: f.period_end }, "Motivo / descrição da cobrança:")}>Lançar cobrança</Button>
      </div>
      <p className="text-xs text-muted-foreground">Só dê baixa depois de ver o valor creditado. Cobrança em aberto ou vencida não bloqueia nem altera nenhum telefone.</p>
    </div>
  );
}

type AdminPhone = { id: string; model: string; status: string; serial_hint: string | null; imei_hint: string | null; requested_at: string | null; last_seen_at: string | null; provider_device_id: string | null };
// Situação técnica dos telefones: a equipe confirma o que o fornecedor provisionou (sem integração).
function AdminPhones({ sub }: { sub: Sub }) {
  const { data = [], refetch } = useQuery({
    queryKey: ["mdm-admin-phones", sub.store_id],
    queryFn: async () => { const r = await db.rpc("mdm_admin_phones", { _store_id: sub.store_id }); if (r.error) throw new Error(r.error.message); return r.data as AdminPhone[]; },
  });
  async function set(p: AdminPhone, status: string) {
    const reason = window.prompt(`Marcar ${p.model} como "${status}". Confirme no painel do fornecedor antes. Motivo:`);
    if (!reason?.trim()) return;
    const extra: Record<string, unknown> = {};
    if (status === "gerenciado") {
      const ios = window.prompt("Versão do iOS (opcional, como aparece no fornecedor):") ?? "";
      const dev = window.prompt("ID do dispositivo no fornecedor (opcional):") ?? "";
      if (ios.trim()) extra["ios_version"] = ios.trim();
      if (dev.trim()) extra["provider_device_id"] = dev.trim();
    }
    const r = await db.rpc("mdm_admin_phone_status", { _phone_id: p.id, _status: status, _data: extra, _reason: reason });
    if (r.error) { toast.error(r.error.message); return; }
    toast.success("Situação registrada."); refetch();
  }
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <p className="font-medium">Telefones da loja</p>
      {data.length === 0 ? <p className="text-muted-foreground">Nenhum telefone cadastrado.</p> : (
        <ul className="divide-y">
          {data.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
              <span>{p.model} · {p.serial_hint ? `série •••${p.serial_hint}` : `IMEI •••${p.imei_hint}`} · <b>{p.status}</b>{p.requested_at ? ` · pedido em ${formatDateTime(p.requested_at)}` : ""}</span>
              <span className="flex gap-1">
                {p.status === "pendente" && <Button size="sm" onClick={() => set(p, "gerenciado")}>Confirmar gerenciado</Button>}
                {p.status === "pendente" && <Button size="sm" variant="outline" onClick={() => set(p, "falha")}>Falha</Button>}
                {p.status === "gerenciado" && <Button size="sm" variant="outline" onClick={() => set(p, "encerrado")}>Encerrar gerenciamento</Button>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">Só marque "gerenciado" depois de confirmar no fornecedor. Nenhum comando é enviado aos aparelhos por aqui.</p>
    </div>
  );
}
