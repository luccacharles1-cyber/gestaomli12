import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ExternalLink, Loader2, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { endAccountSession } from "@/lib/account-auth";
import { acceptanceItems, pendingKey, readSignupDeclaration, type PendingItem } from "@/lib/legal";
import { fetchMyPending, fetchVersion } from "@/lib/legal-client";
import { legalAccept, legalCompleteSignup } from "@/lib/legal.functions";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LegalText } from "./LegalText";

export const LEGAL_PENDING_KEY = ["legal-pending"] as const;

/**
 * Antes de usar o sistema, a conta precisa estar em dia com os documentos publicados que exigem aceite
 * ou ciência (novos usuários e usuários existentes, quando sai uma versão relevante ou o administrador
 * pede novo aceite). O registro é feito pelo servidor, que confere de novo se nada ficou de fora.
 */
export function LegalGate({ userId, userMeta, email, children }: { userId: string; userMeta: unknown; email: string; children: ReactNode }) {
  const completeSignup = useServerFn(legalCompleteSignup);
  const signupTried = useRef(false);
  const [signupDone, setSignupDone] = useState(() => {
    const d = readSignupDeclaration(userMeta);
    return !d || !!d.done;
  });

  // Cadastro: as caixas marcadas no formulário viram aceite no primeiro acesso (com IP e navegador do servidor).
  useEffect(() => {
    if (signupDone || signupTried.current) return;
    signupTried.current = true;
    completeSignup().catch(() => undefined).finally(() => setSignupDone(true));
  }, [signupDone, completeSignup]);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: [...LEGAL_PENDING_KEY, userId],
    queryFn: fetchMyPending,
    enabled: signupDone,
    staleTime: 5 * 60_000,
  });

  if (!signupDone || isLoading)
    return <div className="grid min-h-screen place-items-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (error)
    return (
      <div className="grid min-h-screen place-items-center p-6 text-center">
        <div>
          <p className="font-semibold">Não foi possível conferir os documentos da sua conta.</p>
          <Button className="mt-4" onClick={() => refetch()}>Tentar novamente</Button>
        </div>
      </div>
    );
  if (data && data.length > 0) return <AcceptanceScreen pending={data} email={email} userId={userId} />;
  return <>{children}</>;
}

function AcceptanceScreen({ pending, email, userId }: { pending: PendingItem[]; email: string; userId: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const accept = useServerFn(legalAccept);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState<PendingItem | null>(null);
  const all = pending.every((p) => checked[pendingKey(p)]);

  async function submit() {
    if (!all || busy) return;
    setBusy(true);
    try {
      await accept({ data: { items: acceptanceItems(pending), method: "atualizacao" } });
      toast.success("Aceite registrado.");
      await qc.invalidateQueries({ queryKey: [...LEGAL_PENDING_KEY, userId] });
    } catch (e) {
      toast.error((e as Error).message);
      await qc.invalidateQueries({ queryKey: [...LEGAL_PENDING_KEY, userId] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4 sm:p-6">
      <div className="w-full max-w-xl rounded-2xl border bg-card p-6 sm:p-8">
        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-gold"><ScrollText className="h-4 w-4" aria-hidden="true" />Documentos da plataforma</p>
        <h1 className="mt-2 text-2xl font-semibold">Antes de continuar</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Leia os documentos abaixo. Para usar o MLI Gestão com a conta <strong className="break-all">{email}</strong>, é preciso confirmar cada um deles.
        </p>
        <ul className="mt-6 space-y-3">
          {pending.map((p) => {
            const k = pendingKey(p);
            return (
              <li key={k} className="rounded-lg border p-3">
                <div className="flex items-start gap-3">
                  <Checkbox id={`lg-${k}`} className="mt-0.5" checked={!!checked[k]} onCheckedChange={(v) => setChecked((c) => ({ ...c, [k]: v === true }))} />
                  <label htmlFor={`lg-${k}`} className="text-sm leading-snug">
                    {p.kind === "ciencia" ? "Declaro que li e estou ciente da " : "Li e aceito "}
                    <strong>{p.title}</strong> (versão {p.version_number})
                    {p.store_name && <> em nome da loja <strong>{p.store_name}</strong></>}.
                  </label>
                </div>
                <div className="mt-2 flex flex-wrap gap-3 pl-7 text-sm">
                  <button type="button" className="text-gold underline-offset-4 hover:underline" onClick={() => setReading(p)}>Ler aqui</button>
                  <a href={`/juridico/${p.slug}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-muted-foreground underline-offset-4 hover:underline">
                    Abrir em nova aba<ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                </div>
              </li>
            );
          })}
        </ul>
        <Button className="mt-6 w-full" disabled={!all || busy} onClick={() => void submit()}>{busy ? "Registrando…" : "Confirmar e continuar"}</Button>
        <p className="mt-3 text-xs text-muted-foreground">Registramos a data, a hora, o endereço IP, o navegador e uma cópia do texto aceito. Você pode consultar seus aceites na Central de Privacidade.</p>
        <button
          type="button"
          className="mt-4 w-full text-sm text-muted-foreground hover:underline"
          onClick={async () => {
            try {
              await endAccountSession(qc, () => supabase.auth.signOut({ scope: "local" }), () => {
                localStorage.removeItem("mli.store");
                sessionStorage.removeItem("mli.auth.redirect");
              }, () => navigate({ to: "/auth", replace: true }));
            } catch { toast.error("Não foi possível sair da conta. Tente novamente."); }
          }}
        >
          Sair sem aceitar
        </button>
      </div>
      <VersionDialog item={reading} onClose={() => setReading(null)} />
    </div>
  );
}

function VersionDialog({ item, onClose }: { item: PendingItem | null; onClose: () => void }) {
  const { data, isLoading } = useQuery({
    queryKey: ["legal-version", item?.version_id],
    queryFn: () => fetchVersion(item!.version_id),
    enabled: !!item,
  });
  return (
    <Dialog open={!!item} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader><DialogTitle>{item?.title} — versão {item?.version_number}</DialogTitle></DialogHeader>
        {isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : data ? <LegalText content={data.content} /> : <p className="text-sm text-muted-foreground">Documento indisponível.</p>}
      </DialogContent>
    </Dialog>
  );
}
