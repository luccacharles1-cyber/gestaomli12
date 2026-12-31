import { useMemo, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { CheckCircle2, CircleAlert, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { adminServerStatus } from "@/lib/admin.functions";
import { formatDate, formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

// Abas da administração da plataforma. Toda leitura e escrita passa por funções do banco que
// conferem o papel (admin / super_admin) no servidor; aqui a tela só decide o que mostrar.

const ROLE_LABEL = { super_admin: "Administrador principal", admin: "Administrador" } as const;
const STORE_ROLE: Record<string, string> = { owner: "Proprietário", manager: "Gerente", seller: "Vendedor" };

/** Confirmação com motivo; nas ações destrutivas pede que o e-mail da conta seja digitado. */
export function ConfirmDialog({ title, description, typed, destructive, onConfirm, onClose }: {
  title: string; description: string; typed?: string | undefined; destructive?: boolean | undefined;
  onConfirm: (reason: string) => Promise<string | null>; onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [check, setCheck] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = reason.trim().length >= 5 && (!typed || check.trim().toLowerCase() === typed.toLowerCase());
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true); setError(null);
    const err = await onConfirm(reason.trim());
    setBusy(false);
    if (err) setError(err); else onClose();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="space-y-3">
          <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
          <div className="space-y-1"><Label htmlFor="confirm-reason">Motivo *</Label><Textarea id="confirm-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></div>
          {typed && (
            <div className="space-y-1">
              <Label htmlFor="confirm-typed">Para confirmar, digite <b>{typed}</b></Label>
              <Input id="confirm-typed" autoComplete="off" value={check} onChange={(e) => setCheck(e.target.value)} />
            </div>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
            <Button variant={destructive ? "destructive" : "default"} disabled={!ready || busy}>{busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Confirmar</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type UserRow = { id: string; email: string | null; email_confirmed: boolean; created_at: string; last_sign_in_at: string | null; blocked: boolean; roles: string[]; stores: Array<{ store_id: string; name: string; role: string; sole_owner?: boolean }> };
type Pending = { title: string; description: string; typed?: string | undefined; destructive?: boolean | undefined; run: (reason: string) => Promise<string | null> };

/** Edita o e-mail de login e o perfil da pessoa em cada loja; o banco confere tudo de novo. */
function EditUserDialog({ user, onSaved, onClose }: { user: UserRow; onSaved: () => void; onClose: () => void }) {
  const [email, setEmail] = useState(user.email ?? "");
  const [roles, setRoles] = useState<Record<string, string>>(() => Object.fromEntries(user.stores.map((s) => [s.store_id, s.role])));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const newEmail = email.trim().toLowerCase();
  const emailChanged = newEmail !== (user.email ?? "").toLowerCase();
  const changedRoles = Object.fromEntries(user.stores.filter((s) => roles[s.store_id] !== s.role).map((s) => [s.store_id, roles[s.store_id] ?? s.role]));
  const ready = newEmail !== "" && (emailChanged || Object.keys(changedRoles).length > 0) && reason.trim().length >= 5;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true); setError(null);
    const res = await supabase.rpc("admin_update_user", { _user_id: user.id, _email: emailChanged ? newEmail : "", _roles: changedRoles, _reason: reason.trim() });
    setBusy(false);
    if (res.error) setError(res.error.message); else { onSaved(); onClose(); }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="space-y-3">
          <DialogHeader>
            <DialogTitle>Editar usuário</DialogTitle>
            <DialogDescription className="break-all">{user.email ?? "Conta sem e-mail"}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="edit-user-email">E-mail de login</Label>
            <Input id="edit-user-email" type="email" required maxLength={255} autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
            {emailChanged && <p className="text-xs text-muted-foreground">A senha continua a mesma e a troca vale na hora, sem e-mail de confirmação: confira o endereço. Se a pessoa entra com o Google, essa conta Google continua entrando.</p>}
          </div>
          {user.stores.map((s) => (
            <div key={s.store_id} className="space-y-1">
              <Label htmlFor={`edit-user-role-${s.store_id}`}>Perfil na loja {s.name}</Label>
              <Select value={roles[s.store_id] ?? s.role} onValueChange={(v) => setRoles((r) => ({ ...r, [s.store_id]: v }))} disabled={!!s.sole_owner}>
                <SelectTrigger id={`edit-user-role-${s.store_id}`}><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(STORE_ROLE).map(([k, label]) => <SelectItem key={k} value={k}>{label}</SelectItem>)}</SelectContent>
              </Select>
              {s.sole_owner && <p className="text-xs text-muted-foreground">Único proprietário: a loja precisa de outro antes de mudar este perfil.</p>}
            </div>
          ))}
          <div className="space-y-1">
            <Label htmlFor="edit-user-reason">Motivo (fica na auditoria)</Label>
            <Textarea id="edit-user-reason" required minLength={5} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
            <Button disabled={!ready || busy}>{busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Salvar</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function UsersTab({ superAdmin, selfId }: { superAdmin: boolean; selfId: string }) {
  const qc = useQueryClient();
  const { data = [], error, isLoading } = useQuery({ queryKey: ["admin-users"], queryFn: async () => { const r = await supabase.rpc("admin_users"); if (r.error) throw r.error; return r.data as unknown as UserRow[]; } });
  const [q, setQ] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [editing, setEditing] = useState<UserRow | null>(null);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return data.filter((u) => !t || [u.email, ...u.stores.map((s) => s.name)].some((v) => (v ?? "").toLowerCase().includes(t)));
  }, [data, q]);
  const done = (msg: string) => { toast.success(msg); void qc.invalidateQueries({ queryKey: ["admin-users"] }); void qc.invalidateQueries({ queryKey: ["admin-audit"] }); };
  const role = (u: UserRow, r: "admin" | "super_admin", grant: boolean): Pending => ({
    title: `${grant ? "Conceder" : "Retirar"} papel: ${ROLE_LABEL[r]}`,
    description: grant
      ? `${u.email} passa a ter acesso ${r === "super_admin" ? "total à administração da plataforma, inclusive papéis e configurações globais" : "à administração da plataforma (lojas, planos e MDM)"}.`
      : `${u.email} deixa de ter esse acesso.`,
    typed: grant ? undefined : u.email ?? undefined,
    destructive: !grant,
    run: async (reason) => {
      const res = await supabase.rpc("admin_set_platform_role", { _user_id: u.id, _role: r, _grant: grant, _reason: reason });
      if (res.error) return res.error.message;
      done("Papel atualizado e registrado na auditoria."); return null;
    },
  });
  const block = (u: UserRow, blocked: boolean): Pending => ({
    title: blocked ? "Bloquear usuário" : "Desbloquear usuário",
    description: blocked
      ? `${u.email} não consegue mais entrar e os logins abertos são encerrados. Nenhum dado é apagado.`
      : `${u.email} volta a poder entrar.`,
    typed: blocked ? u.email ?? undefined : undefined,
    destructive: blocked,
    run: async (reason) => {
      const res = await supabase.rpc("admin_set_user_blocked", { _user_id: u.id, _blocked: blocked, _reason: reason });
      if (res.error) return res.error.message;
      done(blocked ? "Usuário bloqueado." : "Usuário desbloqueado."); return null;
    },
  });
  const remove = (u: UserRow): Pending => {
    const orphan = u.stores.filter((s) => s.sole_owner).map((s) => s.name);
    return {
      title: "Excluir usuário",
      description: `A conta ${u.email ?? ""} é apagada e a pessoa perde o acesso. Não dá para desfazer. Vendas, clientes e estoque das lojas continuam, mas o nome da pessoa pode deixar de aparecer no histórico.${
        orphan.length ? ` ${orphan.length > 1 ? "As lojas" : "A loja"} ${orphan.join(", ")} ${orphan.length > 1 ? "ficam suspensas e sem proprietário" : "fica suspensa e sem proprietário"}, com os dados guardados.` : ""}`,
      typed: u.email ?? undefined,
      destructive: true,
      run: async (reason) => {
        const res = await supabase.rpc("admin_delete_user", { _user_id: u.id, _suspend_stores: orphan.length > 0, _reason: reason });
        if (res.error) return res.error.message;
        done("Usuário excluído."); void qc.invalidateQueries({ queryKey: ["admin-stores"] }); return null;
      },
    };
  };

  if (isLoading) return <p className="text-sm text-muted-foreground">Carregando…</p>;
  if (error) return <p className="text-destructive">{(error as Error).message}</p>;
  return (
    <div className="space-y-3">
      <Input className="max-w-xs" placeholder="Buscar e-mail ou loja" value={q} onChange={(e) => setQ(e.target.value)} />
      {!superAdmin && <p className="text-xs text-muted-foreground">Somente o administrador principal concede papéis, bloqueia, edita ou exclui contas.</p>}
      <ul className="divide-y rounded-xl border bg-card text-sm">
        {list.length === 0 && <li className="p-4 text-muted-foreground">Nenhum usuário.</li>}
        {list.map((u) => {
          const self = u.id === selfId;
          const isSuper = u.roles.includes("super_admin");
          const isAdmin = u.roles.includes("admin") || isSuper;
          return (
            <li key={u.id} className="flex flex-wrap items-start gap-3 p-3">
              <div className="min-w-[14rem] flex-1">
                <p className="break-all font-medium">{u.email ?? "—"}{self && <span className="text-muted-foreground"> (você)</span>}</p>
                <p className="text-xs text-muted-foreground">
                  {u.email_confirmed ? "E-mail confirmado" : "E-mail não confirmado"} · cadastro {formatDate(u.created_at)} · último acesso {u.last_sign_in_at ? formatDateTime(u.last_sign_in_at) : "—"}
                </p>
                <p className="text-xs text-muted-foreground">{u.stores.length ? u.stores.map((s) => `${s.name} (${STORE_ROLE[s.role] ?? s.role})`).join(" · ") : "Sem loja"}</p>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {isSuper && <Badge>{ROLE_LABEL.super_admin}</Badge>}
                {!isSuper && isAdmin && <Badge variant="secondary">{ROLE_LABEL.admin}</Badge>}
                {u.blocked && <Badge variant="destructive">Bloqueado</Badge>}
              </div>
              {superAdmin && !self && (
                <div className="flex flex-wrap gap-1">
                  {!isAdmin && !u.blocked && <Button size="sm" variant="outline" disabled={!u.email_confirmed} onClick={() => setPending(role(u, "admin", true))}>Tornar administrador</Button>}
                  {isAdmin && !isSuper && <Button size="sm" variant="outline" onClick={() => setPending(role(u, "super_admin", true))}>Tornar principal</Button>}
                  {isSuper && <Button size="sm" variant="outline" onClick={() => setPending(role(u, "super_admin", false))}>Retirar principal</Button>}
                  {isAdmin && !isSuper && <Button size="sm" variant="outline" onClick={() => setPending(role(u, "admin", false))}>Retirar administrador</Button>}
                  {!isAdmin && (u.blocked
                    ? <Button size="sm" variant="outline" onClick={() => setPending(block(u, false))}>Desbloquear</Button>
                    : <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setPending(block(u, true))}>Bloquear</Button>)}
                  {!isAdmin && <Button size="sm" variant="outline" onClick={() => setEditing(u)}>Editar</Button>}
                  {!isAdmin && <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setPending(remove(u))}>Excluir</Button>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted-foreground">Papéis só vão para contas com e-mail confirmado. Bloquear impede o login sem apagar dados; para bloquear, editar ou excluir um administrador, retire o papel antes.</p>
      {pending && <ConfirmDialog {...pending} onConfirm={pending.run} onClose={() => setPending(null)} />}
      {editing && <EditUserDialog user={editing} onSaved={() => done("Usuário atualizado.")} onClose={() => setEditing(null)} />}
    </div>
  );
}

type StoreIntegration = {
  store_id: string; name: string;
  whatsapp: { status: string; checked_at: string | null } | null;
  instagram: { status: string; last_webhook_at: string | null } | null;
  google_contacts: { status: string; last_sync_at: string | null } | null;
  mercado_phone: { import_from: string | null; last_run_at: string | null } | null;
  mdm: { status: string } | null;
  ai: { enabled: boolean } | null;
};

export function IntegrationsTab() {
  const serverFn = useServerFn(adminServerStatus);
  const server = useQuery({ queryKey: ["admin-server-status"], queryFn: () => serverFn() });
  const stores = useQuery({ queryKey: ["admin-integrations"], queryFn: async () => { const r = await supabase.rpc("admin_integrations"); if (r.error) throw r.error; return r.data as unknown as StoreIntegration[]; } });
  const cell = (v: { status?: string; enabled?: boolean; import_from?: string | null } | null) =>
    !v ? <span className="text-muted-foreground">—</span>
      : "enabled" in v ? (v.enabled ? "Ligado" : "Desligado")
      : "import_from" in v ? "Configurado"
      : <span>{v.status}</span>;
  return (
    <div className="space-y-6">
      <section>
        <h2 className="mb-2 font-semibold">Credenciais no servidor</h2>
        {server.error ? <p className="text-destructive">{(server.error as Error).message}</p> : !server.data ? <p className="text-sm text-muted-foreground">Carregando…</p> : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {server.data.map((s) => (
              <li key={s.id} className="rounded-xl border bg-card p-3 text-sm">
                <p className="flex items-center gap-2 font-medium">
                  {s.configured === s.total ? <CheckCircle2 className="h-4 w-4 text-success" /> : <CircleAlert className="h-4 w-4 text-warning-foreground" />}{s.label}
                </p>
                <p className="text-xs text-muted-foreground">{s.configured} de {s.total} configurada(s){s.missing.length ? ` · falta: ${s.missing.join(", ")}` : ""}</p>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-muted-foreground">Só mostra se cada chave existe no servidor; os valores nunca saem dele. As chaves são trocadas nas variáveis de ambiente da hospedagem.</p>
      </section>
      <section>
        <h2 className="mb-2 font-semibold">Situação por loja</h2>
        {stores.error ? <p className="text-destructive">{(stores.error as Error).message}</p> : (
          <div className="overflow-x-auto rounded-xl border bg-card">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase text-muted-foreground"><tr className="border-b">
                <th className="p-3">Loja</th><th className="p-3">WhatsApp</th><th className="p-3">Instagram</th><th className="p-3">Google Contatos</th><th className="p-3">Mercado Phone</th><th className="p-3">MDM</th><th className="p-3">AI Admin</th>
              </tr></thead>
              <tbody className="divide-y">
                {(stores.data ?? []).map((s) => (
                  <tr key={s.store_id}>
                    <td className="p-3 font-medium">{s.name}</td><td className="p-3">{cell(s.whatsapp)}</td><td className="p-3">{cell(s.instagram)}</td>
                    <td className="p-3">{cell(s.google_contacts)}</td><td className="p-3">{cell(s.mercado_phone)}</td><td className="p-3">{cell(s.mdm)}</td><td className="p-3">{cell(s.ai)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

type Settings = Record<string, { value: { active?: boolean; text?: string; level?: string }; updated_at: string; updated_by: string | null }>;

export function SettingsTab({ superAdmin }: { superAdmin: boolean }) {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ["admin-settings"], queryFn: async () => { const r = await supabase.rpc("admin_settings"); if (r.error) throw r.error; return r.data as unknown as Settings; } });
  const current = data?.["global_notice"];
  const [form, setForm] = useState<{ active: boolean; text: string; level: string } | null>(null);
  const f = form ?? { active: !!current?.value.active, text: current?.value.text ?? "", level: current?.value.level ?? "info" };
  const [confirm, setConfirm] = useState(false);
  if (error) return <p className="text-destructive">{(error as Error).message}</p>;
  return (
    <div className="max-w-xl space-y-4">
      <section className="space-y-3 rounded-xl border bg-card p-4 text-sm">
        <h2 className="font-semibold">Aviso global</h2>
        <p className="text-muted-foreground">Faixa exibida no topo do Gestão MLI para todos os usuários logados (ex.: manutenção programada).</p>
        <label className="flex items-center gap-2"><Switch checked={f.active} disabled={!superAdmin} onCheckedChange={(v) => setForm({ ...f, active: v })} />Exibir aviso</label>
        <div className="space-y-1"><Label htmlFor="notice-text">Texto</Label><Textarea id="notice-text" maxLength={300} disabled={!superAdmin} value={f.text} onChange={(e) => setForm({ ...f, text: e.target.value })} /></div>
        <div className="space-y-1"><Label>Tipo</Label>
          <Select value={f.level} disabled={!superAdmin} onValueChange={(v) => setForm({ ...f, level: v })}><SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="info">Informação</SelectItem><SelectItem value="warning">Atenção</SelectItem></SelectContent></Select>
        </div>
        {current && <p className="text-xs text-muted-foreground">Última alteração: {formatDateTime(current.updated_at)}{current.updated_by ? ` · ${current.updated_by}` : ""}</p>}
        {superAdmin ? <Button disabled={!form} onClick={() => setConfirm(true)}>Salvar aviso</Button> : <p className="text-xs text-muted-foreground">Somente o administrador principal altera configurações globais.</p>}
      </section>
      <p className="text-xs text-muted-foreground">Configurações do MDM (termos, aviso de cancelamento e planos) ficam na aba MDM. Planos do Gestão ficam na aba Planos.</p>
      {confirm && (
        <ConfirmDialog title="Salvar aviso global" description={f.active ? "O aviso passa a aparecer para todos os usuários." : "O aviso deixa de aparecer."}
          onConfirm={async (reason) => {
            const r = await supabase.rpc("admin_set_setting", { _key: "global_notice", _value: f, _reason: reason });
            if (r.error) return r.error.message;
            toast.success("Configuração salva e registrada na auditoria.");
            setForm(null);
            void qc.invalidateQueries({ queryKey: ["admin-settings"] });
            void qc.invalidateQueries({ queryKey: ["platform-notice"] });
            return null;
          }}
          onClose={() => setConfirm(false)} />
      )}
    </div>
  );
}

type AuditRow = { id: string; created_at: string; action: string; reason: string | null; before: unknown; after: unknown; store: string | null; actor: string | null };

export function AuditTab() {
  const { data = [], error, isLoading } = useQuery({ queryKey: ["admin-audit"], queryFn: async () => { const r = await supabase.rpc("admin_audit_log", { _limit: 300 }); if (r.error) throw r.error; return r.data as unknown as AuditRow[]; } });
  const [q, setQ] = useState("");
  const list = data.filter((a) => !q.trim() || [a.action, a.actor, a.store, a.reason].some((v) => (v ?? "").toLowerCase().includes(q.trim().toLowerCase())));
  if (isLoading) return <p className="text-sm text-muted-foreground">Carregando…</p>;
  if (error) return <p className="text-destructive">{(error as Error).message}</p>;
  return (
    <div className="space-y-3">
      <Input className="max-w-xs" placeholder="Filtrar por ação, pessoa, loja ou motivo" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="divide-y rounded-xl border bg-card text-sm">
        {list.length === 0 && <li className="p-4 text-muted-foreground">Sem registros.</li>}
        {list.map((a) => (
          <li key={a.id} className="p-3">
            <p><b>{a.action}</b> · {formatDateTime(a.created_at)} · {a.actor ?? "sistema"}{a.store ? ` · ${a.store}` : ""}</p>
            {a.reason && <p className="text-muted-foreground">Motivo: {a.reason}</p>}
            {(a.before != null || a.after != null) && <p className="break-all text-xs text-muted-foreground">{JSON.stringify(a.before)} → {JSON.stringify(a.after)}</p>}
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">Últimos 300 registros. Os registros não podem ser alterados nem apagados pelo aplicativo.</p>
    </div>
  );
}
