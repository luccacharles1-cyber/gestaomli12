import { useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Copy, ExternalLink, Loader2, MessageCircle, QrCode } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { asaasCancelCharge, asaasConnect, asaasCreateCharge, asaasUpdate } from "@/lib/asaas.functions";
import { formatDateTime } from "@/lib/format";
import { DEFAULT_BLOCK_DAYS, DEFAULT_TEMPLATE, TEMPLATE_VARS, fillTemplate, suggestBlock, whatsappUrl } from "@/lib/mdm-billing";
import type { Installment } from "@/lib/mdm-dashboard";
import { formatBRL } from "@/lib/money";
import { useStore } from "@/lib/store-context";
import { db, rpc } from "./shared";
import { Panel } from "./sections";

type Env = "producao" | "sandbox";
type Connection = { environment: Env; key_last4: string; holder: string | null; account_id: string; reminders: boolean; active: boolean; tested_at: string | null };
type Charge = { id: string; installment_id: string; environment: Env; status: "criando" | "pendente" | "revisar"; invoice_url: string | null; pix_payload: string | null; note: string | null };

/** Regras, conexão e cobranças que pedem atenção. A chave da API nunca chega ao navegador. */
function useBilling() {
  const { store } = useStore();
  return useQuery({
    queryKey: ["mdm-billing", store.id],
    queryFn: async () => {
      const [s, c, h] = await Promise.all([
        db.from("mdm_billing_settings").select("message_template, block_suggest_days").eq("store_id", store.id).maybeSingle(),
        db.from("asaas_connections").select("environment, key_last4, holder, account_id, reminders, active, tested_at").eq("store_id", store.id).maybeSingle(),
        db.from("asaas_charges").select("id, installment_id, environment, status, invoice_url, pix_payload, note").eq("store_id", store.id).in("status", ["criando", "pendente", "revisar"]).order("created_at").limit(1000),
      ]);
      const e = s.error ?? c.error ?? h.error;
      if (e) throw new Error(e.message);
      return {
        template: (s.data?.message_template as string | undefined) ?? DEFAULT_TEMPLATE,
        days: (s.data?.block_suggest_days as number | undefined) ?? DEFAULT_BLOCK_DAYS,
        connection: c.data as Connection | null,
        charges: new Map((h.data as Charge[]).map((x) => [x.installment_id, x])),
        review: (h.data as Charge[]).filter((x) => x.status === "revisar"),
      };
    },
  });
}

/** Executa uma ação, mostra o resultado e atualiza a cobrança. */
function useAction() {
  const { store } = useStore();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await fn();
      if (done) toast.success(done);
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ["mdm-billing", store.id] });
    }
  };
  return { busy, run };
}

export function BlockBadge({ days }: { days: number }) {
  const { data } = useBilling();
  if (!data || !suggestBlock(days, data.days)) return null;
  return <Badge variant="outline" className="border-destructive/60 font-normal text-destructive" title={`Passou de ${data.days} dia(s) de atraso. É só um aviso: nenhum comando é enviado ao aparelho.`}>Avaliar bloqueio</Badge>;
}

export function ChargeActions({ i }: { i: Installment }) {
  const { store, perms } = useStore();
  const { data } = useBilling();
  const [open, setOpen] = useState(false);
  const { busy, run } = useAction();
  const create = useServerFn(asaasCreateCharge);
  const cancel = useServerFn(asaasCancelCharge);
  if (!data) return null;
  const ch = data.charges.get(i.id);
  const live = ch && ch.status !== "revisar" ? ch : undefined;
  const real = live?.environment === "producao" ? live : undefined; // Pix de teste nunca vai para o cliente
  const wa = whatsappUrl(i.client_whatsapp, fillTemplate(data.template, i, store.name || "nossa loja", real?.invoice_url ?? null));
  const pix = perms.registerPayments && (live || (data.connection?.active && !ch));
  return (
    <>
      {ch?.status === "revisar" && <Badge variant="outline" className="border-gold/60 text-gold" title={ch.note ?? undefined}>Pix a revisar</Badge>}
      {pix && <Button size="sm" variant="ghost" onClick={() => setOpen(true)}><QrCode className="h-4 w-4" />{live ? "Ver Pix" : "Pix"}</Button>}
      {wa && <Button size="sm" variant="ghost" asChild><a href={wa} target="_blank" rel="noopener noreferrer"><MessageCircle className="h-4 w-4" />Cobrar</a></Button>}
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Pix da {i.number}ª parcela</DialogTitle>
            <DialogDescription>{i.client_name} · {formatBRL(i.open)}</DialogDescription>
          </DialogHeader>
          {(live?.environment ?? data.connection?.environment) === "sandbox" && <p className="rounded-md border border-gold/40 p-2 text-xs">Ambiente de teste: este Pix não é de verdade e não dá baixa na parcela.</p>}
          {live?.pix_payload ? (
            <div className="space-y-2">
              <Label htmlFor={`pix-${i.id}`}>Pix copia e cola</Label>
              <Textarea id={`pix-${i.id}`} readOnly rows={4} className="break-all text-xs" value={live.pix_payload} onFocus={(e) => e.target.select()} />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(live.pix_payload ?? "").then(() => toast.success("Pix copiado."), () => toast.error("Não foi possível copiar. Selecione o texto."))}><Copy className="h-4 w-4" />Copiar</Button>
                {live.invoice_url && <Button size="sm" variant="outline" asChild><a href={live.invoice_url} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-4 w-4" />Abrir cobrança</a></Button>}
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{live ? "A última tentativa não terminou. Continue para recuperar a mesma cobrança, sem duplicar." : "A cobrança é criada na conta Asaas da loja, com o CPF do cliente. Quando ele pagar, só esta parcela recebe a baixa."}
              {!live && data.connection?.reminders ? " O Asaas também vai avisar o cliente." : ""}</p>
          )}
          <DialogFooter>
            {live && <Button variant="ghost" disabled={busy} onClick={async () => { if (await run(() => cancel({ data: { storeId: store.id, chargeId: live.id } }), "Pix cancelado.")) setOpen(false); }}>Cancelar Pix</Button>}
            {!live?.pix_payload && <Button disabled={busy} onClick={() => run(() => create({ data: { storeId: store.id, installmentId: i.id } }), "Pix gerado.")}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}{live ? "Continuar" : "Gerar Pix"}</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function BillingSettings() {
  const { member, perms } = useStore();
  const { data, error, refetch } = useBilling();
  if (error) return <Panel title="Cobrança das parcelas"><div className="p-4 text-sm"><p className="text-destructive">Não foi possível carregar a cobrança.</p><Button size="sm" variant="outline" className="mt-2" onClick={() => refetch()}>Tentar novamente</Button></div></Panel>;
  if (!data) return null;
  return (
    <>
      <Gateway key={data.connection?.key_last4 ?? "novo"} c={data.connection} canEdit={member.role === "owner"} review={data.review} />
      <Rules key={`${data.template}${data.days}`} template={data.template} days={data.days} canEdit={perms.manageTeam} />
    </>
  );
}

function Gateway({ c, canEdit, review }: { c: Connection | null; canEdit: boolean; review: Charge[] }) {
  const { store } = useStore();
  const [edit, setEdit] = useState(false);
  const [env, setEnv] = useState<Env>(c?.environment ?? "producao");
  const [apiKey, setApiKey] = useState("");
  const [email, setEmail] = useState("");
  const [account, setAccount] = useState(c?.account_id ?? "");
  const [reminders, setReminders] = useState(c?.reminders ?? false);
  const { busy, run } = useAction();
  const connect = useServerFn(asaasConnect);
  const update = useServerFn(asaasUpdate);
  const accounts = useQuery({
    queryKey: ["mdm-billing-accounts", store.id], enabled: canEdit,
    queryFn: async () => ((await db.from("financial_accounts").select("id, name").eq("store_id", store.id).eq("active", true).order("name")).data ?? []) as Array<{ id: string; name: string }>,
  });
  const form = canEdit && (!c || edit);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(() => connect({ data: { storeId: store.id, environment: env, apiKey: apiKey.trim(), email: email.trim(), accountId: account, reminders } }), "Asaas conectado.");
    if (ok) { setApiKey(""); setEdit(false); }
  };
  const act = (action: "testar" | "ligar" | "desligar", done: string) => run(() => update({ data: { storeId: store.id, action } }), done);
  return (
    <Panel title="Pix das parcelas (Asaas)" action={<Badge variant="outline" className={cn("font-normal", c?.active && "border-emerald-500/50 text-emerald-600 dark:text-emerald-400")}>{!c ? "Não conectado" : c.active ? "Ativo" : "Desligado"}</Badge>}>
      <div className="space-y-4 p-4 text-sm">
        <p className="text-muted-foreground">As cobranças saem da conta Asaas da própria loja. Quando o cliente paga, a parcela recebe a baixa no Financeiro.</p>
        {review.length > 0 && <div className="rounded-md border border-gold/40 bg-gold-soft/20 p-3"><p className="font-medium">{review.length} Pix recebido(s) sem baixa automática</p><ul className="mt-1 list-disc pl-5 text-muted-foreground">{review.slice(0, 5).map((r) => <li key={r.id}>{r.note}</li>)}</ul></div>}
        {c && (
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[["Titular", c.holder ?? "—"], ["Chave", `•••• ${c.key_last4}`], ["Ambiente", c.environment === "producao" ? "Produção" : "Sandbox (teste)"], ["Último teste", c.tested_at ? formatDateTime(c.tested_at) : "—"]].map(([l, v]) => <div key={l}><dt className="text-xs text-muted-foreground">{l}</dt><dd className="font-medium">{v}</dd></div>)}
          </dl>
        )}
        {c && canEdit && !edit && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act("testar", "Conexão funcionando.")}>Testar conexão</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => (c.active ? act("desligar", "Asaas desligado. Os Pix já emitidos continuam valendo.") : act("ligar", "Asaas ativo."))}>{c.active ? "Desligar" : "Ligar"}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEdit(true)}>Trocar chave ou opções</Button>
          </div>
        )}
        {form && (
          <form onSubmit={submit} className="space-y-4">
            <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
              <li>Entre na sua conta do Asaas, já aprovada e com uma chave Pix cadastrada.</li>
              <li>Em Integrações, gere uma chave de API e copie.</li>
              <li>Cole abaixo. O sistema confere a chave e cadastra os avisos de pagamento sozinho.</li>
            </ol>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1"><Label htmlFor="as-env">Ambiente</Label>
                <select id="as-env" className="h-9 w-full rounded-md border bg-background px-3 text-sm" value={env} onChange={(e) => setEnv(e.target.value as Env)}><option value="producao">Produção (cobranças reais)</option><option value="sandbox">Sandbox (só teste)</option></select></div>
              <div className="space-y-1"><Label htmlFor="as-key">Chave de API</Label><Input id="as-key" type="password" autoComplete="off" required minLength={20} value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="Cole a chave aqui" /></div>
              <div className="space-y-1"><Label htmlFor="as-mail">E-mail para avisos de falha</Label><Input id="as-mail" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
              <div className="space-y-1"><Label htmlFor="as-acc">Conta do Financeiro que recebe</Label>
                <select id="as-acc" required className="h-9 w-full rounded-md border bg-background px-3 text-sm" value={account} onChange={(e) => setAccount(e.target.value)}><option value="">Escolha…</option>{accounts.data?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
                {accounts.data?.length === 0 && <p className="text-xs text-muted-foreground">Cadastre uma conta no Financeiro primeiro.</p>}</div>
            </div>
            <div className="flex items-start gap-3"><Switch id="as-rem" checked={reminders} onCheckedChange={setReminders} /><div><Label htmlFor="as-rem">Deixar o Asaas avisar o cliente sozinho</Label><p className="text-xs text-muted-foreground">O Asaas manda os lembretes pelos canais da sua conta e pode cobrar por eles. Vale para os próximos Pix.</p></div></div>
            <div className="flex gap-2"><Button size="sm" disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}Conferir e conectar</Button>{edit && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setEdit(false); setApiKey(""); }}>Voltar</Button>}</div>
            <p className="text-xs text-muted-foreground">A chave é guardada cifrada. Depois de salvar, só os 4 últimos caracteres aparecem.</p>
          </form>
        )}
        {!c && !canEdit && <p className="text-muted-foreground">Somente o proprietário conecta a conta.</p>}
      </div>
    </Panel>
  );
}

function Rules({ template, days, canEdit }: { template: string; days: number; canEdit: boolean }) {
  const { store } = useStore();
  const [text, setText] = useState(template);
  const [limit, setLimit] = useState(String(days));
  const ref = useRef<HTMLTextAreaElement>(null);
  const { busy, run } = useAction();
  const insert = (v: string) => {
    const el = ref.current, a = el?.selectionStart ?? text.length, b = el?.selectionEnd ?? a;
    setText(`${text.slice(0, a)}{${v}}${text.slice(b)}`);
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(a + v.length + 2, a + v.length + 2); });
  };
  return (
    <Panel title="Mensagem e regras de cobrança">
      <form className="space-y-4 p-4 text-sm" onSubmit={(e) => { e.preventDefault(); void run(() => rpc("mdm_billing_settings_save", { _store_id: store.id, _template: text, _days: Number(limit) }), "Regras salvas."); }}>
        <fieldset disabled={!canEdit || busy} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="bill-msg">Mensagem do botão "Cobrar" (WhatsApp)</Label>
            <Textarea id="bill-msg" ref={ref} rows={5} required maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
            <div className="flex flex-wrap gap-1.5">{TEMPLATE_VARS.map((v) => <Button key={v} type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => insert(v)} aria-label={`Inserir ${v}`}>{`{${v}}`}</Button>)}</div>
            <p className="text-xs text-muted-foreground">O botão abre o WhatsApp com a mensagem pronta, e quem envia é você. Sem Pix gerado, a linha com {"{link}"} não aparece.</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="bill-days">Sugerir bloqueio após (dias de atraso)</Label>
            <Input id="bill-days" type="number" min={1} max={60} required className="w-28" value={limit} onChange={(e) => setLimit(e.target.value)} />
            <p className="text-xs text-muted-foreground">Mostra "Avaliar bloqueio" na lista de clientes desta aba. Nenhum aparelho é bloqueado pelo sistema.</p>
          </div>
          {canEdit && <Button size="sm">{busy && <Loader2 className="h-4 w-4 animate-spin" />}Salvar</Button>}
        </fieldset>
      </form>
    </Panel>
  );
}
