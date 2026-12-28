import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, ArrowLeft, CheckCircle2, Clock, Copy, Loader2, Lock, Search, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/format";
import {
  DELAY_DEFAULT, DELAY_KEY, DELAY_MAX, RESTRICTIONS, lockedPayload, restrictionState, restrictionsPayload, searchRestrictions, type RestrictionProfile,
} from "@/lib/mdm-restrictions";
import { ninjaLinkPolicy, ninjaPoliciesList, ninjaStatus } from "@/lib/ninjaone.functions";
import { rpc } from "./shared";

// Restrições do iPhone ligadas à política iOS da NinjaOne. A API da NinjaOne não altera políticas: aqui a loja escolhe,
// o sistema gera o perfil da Apple e a pessoa o cola na política. "Aplicado" é sempre informado por ela.

export function RestrictionsButton({ storeId }: { storeId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}><ShieldCheck className="h-4 w-4" />Restrições do iPhone</Button>
      {open && <RestrictionsDialog storeId={storeId} onClose={() => setOpen(false)} />}
    </>
  );
}

function RestrictionsDialog({ storeId, onClose }: { storeId: string; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["mdm-restrictions", storeId],
    queryFn: () => rpc<RestrictionProfile | null>("mdm_restrictions_get", { _store_id: storeId }),
    staleTime: 0,
    gcTime: 0, // reabrir sempre lê a versão atual do banco
    refetchOnWindowFocus: false,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[90dvh] max-w-2xl flex-col">
        <DialogHeader>
          <DialogTitle>Restrições do iPhone</DialogTitle>
          <DialogDescription>Valem para todos os iPhones que usam a política escolhida na NinjaOne.</DialogDescription>
        </DialogHeader>
        {q.isLoading ? (
          <div className="grid place-items-center p-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : q.error || q.data === undefined ? (
          <div className="space-y-3 text-sm">
            <p className="text-destructive">{(q.error as Error | null)?.message ?? "Não foi possível carregar."}</p>
            <Button size="sm" variant="outline" onClick={() => q.refetch()}>Tentar novamente</Button>
          </div>
        ) : (
          <Editor storeId={storeId} profile={q.data} onClose={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Editor({ storeId, profile, onClose }: { storeId: string; profile: RestrictionProfile | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [on, setOn] = useState(() => new Set(profile?.keys ?? []));
  const [delay, setDelay] = useState(String(profile?.update_delay_days ?? DELAY_DEFAULT));
  const [q, setQ] = useState("");
  const [view, setView] = useState<"escolher" | "aplicar" | "bloqueio">("escolher");
  const [busy, setBusy] = useState(false);
  const groups = useMemo(() => searchRestrictions(q), [q]);
  const days = Number(delay);
  const delayOk = Number.isInteger(days) && days >= 1 && days <= DELAY_MAX;
  const dirty = on.size !== (profile?.keys.length ?? 0) || (profile?.keys ?? []).some((k) => !on.has(k))
    || (on.has(DELAY_KEY) && days !== (profile?.update_delay_days ?? DELAY_DEFAULT));
  const state = restrictionState(profile);

  const update = (p: RestrictionProfile) => qc.setQueryData(["mdm-restrictions", storeId], p);
  const save = async () => {
    setBusy(true);
    try {
      update(await rpc<RestrictionProfile>("mdm_restrictions_save", {
        _store_id: storeId, _keys: [...on], _revision: profile?.revision ?? 0,
        _update_delay_days: on.has(DELAY_KEY) ? days : profile?.update_delay_days ?? DELAY_DEFAULT,
      }));
      setView("aplicar");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (key: string, v: boolean) => setOn((s) => {
    const n = new Set(s);
    if (v) n.add(key); else n.delete(key);
    return n;
  });

  if (view !== "escolher" && profile) return <Apply key={view} storeId={storeId} lock={view === "bloqueio"} profile={profile} onUpdate={update} onBack={() => setView("escolher")} onClose={onClose} />;

  return (
    <>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="font-medium">{on.size} de {RESTRICTIONS.length} restrições ligadas</span>
          <StateLine profile={profile} state={state} />
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-9 pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar restrição (câmera, AirDrop, apagar...)" aria-label="Buscar restrição" />
        </div>
      </div>
      <div className="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1">
        {groups.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">Nenhuma restrição encontrada.</p>}
        {groups.map((g) => (
          <section key={g.id} aria-labelledby={`restr-${g.id}`}>
            <h3 id={`restr-${g.id}`} className="mb-1.5 text-xs font-medium text-muted-foreground">{g.title}</h3>
            <ul className="divide-y rounded-lg border bg-card">
              {g.items.map((i) => (
                <li key={i.key} className="px-4 py-3 text-sm">
                  <div className="flex items-start justify-between gap-4">
                    <label htmlFor={`restr-${i.key}`} className="min-w-0 cursor-pointer">
                      <span className="font-medium">{i.label}</span>
                      <span className="block text-xs text-muted-foreground">{i.help}{i.supervised ? "" : " Não exige iPhone supervisionado."}</span>
                      {i.warn && <span className="mt-1 flex gap-1.5 text-xs text-gold"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />{i.warn}</span>}
                    </label>
                    <Switch id={`restr-${i.key}`} checked={on.has(i.key)} onCheckedChange={(v) => toggle(i.key, v)} disabled={busy} className="mt-0.5" />
                  </div>
                  {i.key === DELAY_KEY && on.has(DELAY_KEY) && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                      <label htmlFor="restr-delay">Prazo em dias (1 a {DELAY_MAX})</label>
                      <Input id="restr-delay" type="number" inputMode="numeric" min={1} max={DELAY_MAX} className="h-8 w-20" value={delay} onChange={(e) => setDelay(e.target.value)} aria-invalid={!delayOk} />
                      {!delayOk && <span className="text-destructive">Informe de 1 a {DELAY_MAX}.</span>}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
        <p className="text-xs text-muted-foreground">Fora as marcadas, as restrições só funcionam em iPhone supervisionado (Apple Business ou Apple Configurator).</p>
      </div>
      <DialogFooter className="gap-2 sm:space-x-0">
        {!dirty && profile && profile.policy_id !== null && (
          <Button variant="ghost" className="sm:mr-auto" onClick={() => setView("bloqueio")}><Lock className="h-4 w-4" />Política de bloqueio</Button>
        )}
        <Button variant="outline" onClick={onClose}>Fechar</Button>
        {!dirty && profile && profile.revision > 0 ? (
          <Button className="bg-gold text-gold-foreground hover:bg-gold/90" onClick={() => setView("aplicar")}>Aplicar na NinjaOne</Button>
        ) : (
          <Button className="bg-gold text-gold-foreground hover:bg-gold/90" onClick={save} disabled={busy || !dirty || (on.has(DELAY_KEY) && !delayOk)}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}Salvar e continuar
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function StateLine({ profile, state }: { profile: RestrictionProfile | null; state: ReturnType<typeof restrictionState> }) {
  if (state === "aplicado") return <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />Informado como aplicado em {formatDateTime(profile!.applied_at!)}</span>;
  if (state === "pendente") return <span className="flex items-center gap-1.5 text-xs text-gold"><Clock className="h-3.5 w-3.5" />Falta aplicar na NinjaOne</span>;
  return null;
}

function Apply({ storeId, lock, profile, onUpdate, onBack, onClose }: {
  storeId: string; lock: boolean; profile: RestrictionProfile; onUpdate: (p: RestrictionProfile) => void; onBack: () => void; onClose: () => void;
}) {
  const getStatus = useServerFn(ninjaStatus);
  const listPolicies = useServerFn(ninjaPoliciesList);
  const linkPolicy = useServerFn(ninjaLinkPolicy);
  const status = useQuery({ queryKey: ["ninjaone", storeId, "status"], queryFn: () => getStatus({ data: { storeId } }) });
  const ready = !!status.data?.configured && !!status.data.link;
  const policies = useQuery({
    queryKey: ["ninjaone", storeId, "ios-policies"], enabled: ready, retry: false, staleTime: 60_000,
    queryFn: () => listPolicies({ data: { storeId } }),
  });
  const [busy, setBusy] = useState(false);
  const payload = lock ? lockedPayload(profile) : restrictionsPayload(profile);
  const empty = !lock && profile.keys.length === 0;
  const policyId = lock ? profile.locked_policy_id : profile.policy_id;
  const appliedAt = (lock ? profile.locked_applied_revision : profile.applied_revision) === profile.revision
    ? (lock ? profile.locked_applied_at : profile.applied_at) : null;
  const applied = appliedAt !== null;
  const payloadName = lock ? "Gestão MLI Bloqueio" : "Gestão MLI";
  const list = policies.data?.policies ?? [];
  const gone = policies.data && policyId !== null && !list.some((p) => p.id === policyId);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const choose = (id: number) => run(async () => {
    await linkPolicy({ data: { storeId, policyId: id, kind: lock ? "bloqueio" : "normal" } });
    const p = await rpc<RestrictionProfile | null>("mdm_restrictions_get", { _store_id: storeId });
    if (p) onUpdate(p);
  });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(payload);
      toast.success("Perfil copiado.");
    } catch {
      toast.error("O navegador não deixou copiar. Selecione o texto e copie.");
    }
  };
  const confirm = () => run(async () => {
    onUpdate(await rpc<RestrictionProfile>(lock ? "mdm_lock_confirm" : "mdm_restrictions_confirm", { _store_id: storeId, _revision: profile.revision }));
    toast.success("Registrado como aplicado na NinjaOne.");
  });

  return (
    <>
      <div className="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1 text-sm">
        <p className="rounded-lg border border-gold/40 bg-gold-soft/20 p-3">
          {lock
            ? "O botão Bloquear de cada iPhone troca a política dele por esta, que deixa abrir só Telefone e Ajustes. Exige iPhone supervisionado. A Apple está substituindo esta opção desde o iOS 27: teste em um aparelho antes de usar com clientes."
            : "As escolhas estão salvas, mas ainda não chegam sozinhas aos iPhones: a API da NinjaOne não permite alterar as restrições de uma política. Conclua os passos abaixo."}
        </p>
        <section className="space-y-2">
          <h3 className="font-medium">1. Escolha a política {lock ? "de bloqueio" : "de iPhone"}</h3>
          {status.isLoading || policies.isLoading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            : status.error || policies.error ? (
              <div className="space-y-2">
                <p className="text-destructive">{((status.error ?? policies.error) as Error).message}</p>
                <Button size="sm" variant="outline" onClick={() => (status.error ? status.refetch() : policies.refetch())}>Tentar novamente</Button>
              </div>
            ) : !ready ? <p className="text-muted-foreground">{status.data?.configError ?? (status.data?.configured ? "Vincule uma organização no painel NinjaOne da Visão geral." : "A NinjaOne ainda não está configurada no servidor.")}</p>
            : list.length === 0 ? <p className="text-muted-foreground">Nenhuma política de iPhone na NinjaOne. Crie uma em Administration → Policies → MDM Policies.</p>
            : (
              <select className="h-9 w-full rounded-md border bg-background px-3 text-sm" aria-label="Política de iPhone na NinjaOne" disabled={busy}
                value={gone ? "" : policyId ?? ""} onChange={(e) => e.target.value && void choose(Number(e.target.value))}>
                <option value="">Escolha a política</option>
                {list.filter((p) => p.id !== (lock ? profile.policy_id : profile.locked_policy_id)).map((p) => <option key={p.id} value={p.id}>{p.name} (ID {p.id})</option>)}
              </select>
            )}
          {gone && <p className="text-xs text-destructive">A política "{lock ? profile.locked_policy_name : profile.policy_name}" não existe mais na NinjaOne. Escolha outra.</p>}
          <p className="text-xs text-muted-foreground">{lock
            ? "Use uma política criada só para o bloqueio e não a defina como a política da organização: todo aparelho que estiver nela fica bloqueado."
            : "As restrições valem para todos os aparelhos dessa política, inclusive de outras organizações que a usem. Ao trocar de política, apague o payload da antiga."}</p>
        </section>
        <section className="space-y-2">
          <h3 className="font-medium">2. {empty ? "Apague o payload na NinjaOne" : "Cole o perfil na NinjaOne"}</h3>
          <p className="text-muted-foreground">
            Na NinjaOne, abra Administration → Policies → MDM Policies e a política escolhida, seção Custom payload.{" "}
            {empty ? "Apague o payload \"Gestão MLI\": nenhuma restrição está ligada."
              : `Na primeira vez, use Add payload com o nome "${payloadName}". Depois, edite esse mesmo payload e troque todo o conteúdo.`}
          </p>
          {!empty && (
            <>
              <Textarea readOnly value={payload} rows={7} className="font-mono text-xs" aria-label="Perfil de restrições" onFocus={(e) => e.currentTarget.select()} />
              <Button size="sm" variant="outline" onClick={copy}><Copy className="h-4 w-4" />Copiar perfil</Button>
              <p className="text-xs text-muted-foreground">Não configure a mesma restrição também na página Restrictions da política: a Apple avisa que o resultado fica imprevisível.</p>
            </>
          )}
        </section>
        <section className="space-y-2">
          <h3 className="font-medium">3. Confirme aqui</h3>
          <p className="text-muted-foreground">{applied ? `Você informou que esta versão foi aplicada em ${formatDateTime(appliedAt)}.` : "Depois de salvar na NinjaOne, marque como aplicado. O Gestão registra a sua confirmação, sem conferir nos aparelhos."}</p>
        </section>
      </div>
      <DialogFooter className="gap-2 sm:space-x-0">
        <Button variant="ghost" onClick={onBack} disabled={busy}><ArrowLeft className="h-4 w-4" />Restrições</Button>
        {applied ? <Button variant="outline" onClick={onClose}>Fechar</Button> : (
          <Button className="bg-gold text-gold-foreground hover:bg-gold/90" onClick={confirm} disabled={busy || policyId === null || !!gone}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}Já apliquei na NinjaOne
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
