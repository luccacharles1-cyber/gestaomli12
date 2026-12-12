import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { Eye, EyeOff } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { emailReturnUrl, normalizeEmailCode, passwordLogin, safeAccountRedirect } from "@/lib/account-auth";
import { useQuery } from "@tanstack/react-query";
import { Checkbox } from "@/components/ui/checkbox";
import { fetchDocuments, legalDb } from "@/lib/legal-client";

export const Route = createFileRoute("/auth")({
  validateSearch: (search: Record<string, unknown>): { redirect?: string | undefined } => {
    const r = search["redirect"];
    return { redirect: safeAccountRedirect(r) };
  },
  head: () => ({
    meta: [
      { title: "Entrar — MLI Gestão" },
      { name: "description", content: "Acesse ou crie a conta da sua loja no MLI Gestão." },
      { property: "og:title", content: "Entrar — MLI Gestão" },
      { property: "og:description", content: "Acesse ou crie a conta da sua loja no MLI Gestão." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const navigate = useNavigate();
  const { redirect: redirectTo } = Route.useSearch();
  const [tab, setTab] = useState("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");

  const [agreeTerms, setAgreeTerms] = useState(false);
  const [agreePrivacy, setAgreePrivacy] = useState(false);
  const [consents, setConsents] = useState<Record<string, boolean>>({});
  // Documentos publicados exigidos de toda conta (os de proprietário vêm ao criar a loja) e consentimentos opcionais.
  const { data: signupLegal } = useQuery({
    queryKey: ["signup-legal"],
    queryFn: async () => {
      const docs = (await fetchDocuments()).filter((d) => d.current_version_id && d.audience === "todos" && d.acceptance_kind !== "nenhum");
      const p = await legalDb.from("legal_consent_purposes").select("id, title, description").eq("active", true).order("created_at");
      return {
        accept: docs.filter((d) => d.acceptance_kind === "aceite"),
        aware: docs.filter((d) => d.acceptance_kind === "ciencia"),
        purposes: (p.error ? [] : p.data ?? []) as { id: string; title: string; description: string }[],
      };
    },
    staleTime: 5 * 60_000,
  });
  const needTerms = (signupLegal?.accept.length ?? 0) > 0;
  const needPrivacy = (signupLegal?.aware.length ?? 0) > 0;

  const dest = () => redirectTo ?? safeAccountRedirect(sessionStorage.getItem("mli.auth.redirect")) ?? "/app";
  const { data: authenticatedUser } = useQuery({
    queryKey: ["auth-user"],
    queryFn: async () => (await supabase.auth.getUser()).data.user,
  });

  useEffect(() => {
    if (redirectTo) sessionStorage.setItem("mli.auth.redirect", redirectTo);
    if (authenticatedUser) navigate({ href: dest(), replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate, redirectTo, authenticatedUser]);

  async function onLogin(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const { error } = await passwordLogin(email, password, (credentials) => supabase.auth.signInWithPassword(credentials));
    setBusy(false);
    if (error) { toast.error(error.message === "Invalid login credentials" ? "E-mail ou senha incorretos." : error.message); return; }
    navigate({ href: dest() });
  }

  async function onSignup(e: FormEvent) {
    e.preventDefault();
    if (password.length < 8) { toast.error("A senha deve ter pelo menos 8 caracteres."); return; }
    if ((needTerms && !agreeTerms) || (needPrivacy && !agreePrivacy)) { toast.error("Para criar a conta, marque as confirmações obrigatórias."); return; }
    sessionStorage.setItem("mli.auth.redirect", dest());
    setBusy(true);
    // A declaração vai com a conta e vira aceite registrado (com IP, navegador e cópia do texto) no
    // primeiro acesso; o servidor confere se cobre todas as versões vigentes.
    const legal_signup = signupLegal && (needTerms || needPrivacy || Object.values(consents).some(Boolean))
      ? {
          versions: [...(agreeTerms ? signupLegal.accept : []), ...(agreePrivacy ? signupLegal.aware : [])].map((d) => d.current_version_id),
          consents: Object.entries(consents).filter(([, v]) => v).map(([k]) => k),
          declared_at: new Date().toISOString(),
        }
      : undefined;
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: emailReturnUrl(window.location.origin, dest()), ...(legal_signup ? { data: { legal_signup } } : {}) },
    });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    if (data.session) navigate({ href: dest() });
    else setNotice("Enviamos um link de confirmação para o seu e-mail. Confirme para entrar.");
  }

  async function onForgot(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/reset-password?redirect=${encodeURIComponent(dest())}`,
    });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    setNotice("Se houver uma conta com este e-mail, você receberá um link para criar nova senha.");
  }

  // Login por e-mail sem senha: o link volta para a mesma origem (/auth → /app); o código do e-mail
  // entra direto aqui e não depende do endereço de retorno (útil no iPhone pela rede local).
  async function onEmailLink(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    sessionStorage.setItem("mli.auth.redirect", dest());
    setBusy(true);
    const { error } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: emailReturnUrl(window.location.origin, dest()), shouldCreateUser: false },
    });
    setBusy(false);
    if (error) { toast.error(error.message.includes("Signups not allowed") ? "Não há conta com este e-mail." : error.message); return; }
    setCodeSent(true);
    setNotice("Enviamos um e-mail de acesso. Toque no link neste mesmo aparelho ou digite abaixo o código do e-mail.");
  }

  async function onEmailCode(e: FormEvent) {
    e.preventDefault();
    const token = normalizeEmailCode(code);
    if (!token) { toast.error("Digite o código numérico do e-mail."); return; }
    setBusy(true);
    const { error } = await supabase.auth.verifyOtp({ email: email.trim(), token, type: "email" });
    setBusy(false);
    if (error) { toast.error("Código inválido ou expirado. Peça um novo e-mail."); return; }
    navigate({ href: dest() });
  }

  async function oauth(provider: "google") {
    sessionStorage.setItem("mli.auth.redirect", dest());
    // Supabase redireciona para o Google e volta para /auth; o destino fica guardado no sessionStorage.
    const { error } = await supabase.auth.signInWithOAuth({ provider, options: { redirectTo: window.location.origin + "/auth" } });
    if (error) toast.error("Não foi possível entrar. Tente novamente.");
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="hidden flex-col justify-between bg-sidebar p-12 text-sidebar-foreground lg:flex">
        <div className="flex items-center gap-2">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-sidebar-accent font-display text-sm font-bold text-gold">M</span>
          <span className="font-display text-lg font-semibold">MLI Gestão</span>
        </div>
        <div>
          <h2 className="text-3xl font-semibold leading-snug text-sidebar-accent-foreground">
            Cada aparelho rastreado.
            <br />
            Cada número no lugar.
          </h2>
          <p className="mt-4 max-w-sm text-sidebar-foreground/70">Estoque por IMEI, fotos reais e equipe com permissões, num só lugar.</p>
        </div>
        <p className="text-xs text-sidebar-foreground/50">© MLI Gestão</p>
      </div>
      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <h1 className="text-2xl font-semibold">Bem-vindo</h1>
          <p className="mt-1 text-sm text-muted-foreground">{redirectTo?.startsWith("/convite/") ? "Entre ou crie sua conta para conferir e aceitar o convite." : "Entre ou crie a conta da sua loja."}</p>
          {notice && <div className="mt-6 rounded-lg border border-gold/40 bg-gold-soft p-4 text-sm">{notice}</div>}
          <Tabs value={tab} onValueChange={(v) => { setTab(v); setNotice(null); }} className="mt-6">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="login">Entrar</TabsTrigger>
              <TabsTrigger value="signup">Criar conta</TabsTrigger>
            </TabsList>
            <TabsContent value="login">
              <form onSubmit={onLogin} className="mt-4 space-y-4">
                <Field label="E-mail" id="email"><Input id="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
                <Field label="Senha" id="password">
                  <div className="relative">
                    <Input id="password" type={showPassword ? "text" : "password"} autoComplete="current-password" required className="pr-11" value={password} onChange={(e) => setPassword(e.target.value)} />
                    <button
                      type="button"
                      className="absolute inset-y-0 right-0 grid w-11 place-items-center text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                      aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                      aria-pressed={showPassword}
                      onClick={() => setShowPassword((visible) => !visible)}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                    </button>
                  </div>
                </Field>
                <Button className="w-full" disabled={busy}>{busy ? "Entrando…" : "Entrar"}</Button>
                <button type="button" className="w-full text-center text-sm text-muted-foreground underline-offset-4 hover:underline" onClick={() => setTab("forgot")}>
                  Esqueci minha senha
                </button>
                <Button type="button" variant="link" className="w-full" onClick={() => setTab("forgot")}>Ainda não tenho senha</Button>
                <Button type="button" variant="outline" className="w-full" onClick={() => { setTab("email"); setNotice(null); setCodeSent(false); setCode(""); }}>Entrar com link por e-mail</Button>
              </form>
            </TabsContent>
            <TabsContent value="signup">
              <form onSubmit={onSignup} className="mt-4 space-y-4">
                <Field label="E-mail" id="semail"><Input id="semail" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
                <Field label="Senha (mín. 8 caracteres)" id="spassword"><Input id="spassword" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
                {needTerms && (
                  <LegalCheck id="s-terms" checked={agreeTerms} onChange={setAgreeTerms}>
                    Li e aceito {signupLegal!.accept.map((d, i) => (
                      <span key={d.id}>{i > 0 && (i === signupLegal!.accept.length - 1 ? " e " : ", ")}<DocLink slug={d.slug}>{d.title}</DocLink></span>
                    ))}. <span className="text-muted-foreground">(obrigatório)</span>
                  </LegalCheck>
                )}
                {needPrivacy && (
                  <LegalCheck id="s-privacy" checked={agreePrivacy} onChange={setAgreePrivacy}>
                    Declaro que li e estou ciente da {signupLegal!.aware.map((d, i) => (
                      <span key={d.id}>{i > 0 && " e da "}<DocLink slug={d.slug}>{d.title}</DocLink></span>
                    ))}. <span className="text-muted-foreground">(obrigatório)</span>
                  </LegalCheck>
                )}
                {(signupLegal?.purposes.length ?? 0) > 0 && (
                  <fieldset className="space-y-2 rounded-lg border p-3">
                    <legend className="px-1 text-xs text-muted-foreground">Opcional: não é preciso marcar para criar a conta</legend>
                    {signupLegal!.purposes.map((p) => (
                      <LegalCheck key={p.id} id={`s-c-${p.id}`} checked={!!consents[p.id]} onChange={(v) => setConsents((c) => ({ ...c, [p.id]: v }))}>
                        <strong>{p.title}</strong> — {p.description}
                      </LegalCheck>
                    ))}
                  </fieldset>
                )}
                <Button className="w-full" disabled={busy || (needTerms && !agreeTerms) || (needPrivacy && !agreePrivacy)}>{busy ? "Criando…" : "Criar conta"}</Button>
              </form>
            </TabsContent>
            <TabsContent value="email">
              {!codeSent ? (
                <form onSubmit={onEmailLink} className="mt-4 space-y-4">
                  <Field label="E-mail da conta" id="oemail"><Input id="oemail" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
                  <Button className="w-full" disabled={busy}>{busy ? "Enviando…" : "Enviar link de acesso"}</Button>
                  <button type="button" className="w-full text-center text-sm text-muted-foreground hover:underline" onClick={() => setTab("login")}>Voltar</button>
                </form>
              ) : (
                <form onSubmit={onEmailCode} className="mt-4 space-y-4">
                  <Field label="Código do e-mail" id="ocode"><Input id="ocode" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} /></Field>
                  <Button className="w-full" disabled={busy}>{busy ? "Entrando…" : "Entrar com o código"}</Button>
                  <button type="button" className="w-full text-center text-sm text-muted-foreground hover:underline" onClick={() => setCodeSent(false)}>Enviar outro e-mail</button>
                </form>
              )}
            </TabsContent>
            <TabsContent value="forgot">
              <form onSubmit={onForgot} className="mt-4 space-y-4">
                <Field label="E-mail da conta" id="femail"><Input id="femail" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
                <Button className="w-full" disabled={busy}>Enviar link</Button>
                <button type="button" className="w-full text-center text-sm text-muted-foreground hover:underline" onClick={() => setTab("login")}>Voltar</button>
              </form>
            </TabsContent>
          </Tabs>
          <div className="my-6 flex items-center gap-3 text-xs text-muted-foreground"><div className="h-px flex-1 bg-border" />ou<div className="h-px flex-1 bg-border" /></div>
          <div className="space-y-2">
            <Button variant="outline" className="w-full" onClick={() => oauth("google")}>Continuar com Google</Button>
            {(needTerms || needPrivacy) && <p className="text-center text-xs text-muted-foreground">Ao criar a conta com o Google, você confirmará os documentos no primeiro acesso.</p>}
          </div>
          <nav aria-label="Documentos jurídicos" className="mt-8 flex flex-wrap justify-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <Link to="/juridico/$slug" params={{ slug: "termos-de-uso" }} className="underline-offset-4 hover:underline">Termos de Uso</Link>
            <span aria-hidden="true">·</span>
            <Link to="/juridico/$slug" params={{ slug: "politica-de-privacidade" }} className="underline-offset-4 hover:underline">Privacidade</Link>
            <span aria-hidden="true">·</span>
            <Link to="/juridico" className="underline-offset-4 hover:underline">Central Jurídica</Link>
          </nav>
        </div>
      </div>
    </div>
  );
}

function LegalCheck({ id, checked, onChange, children }: { id: string; checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2.5">
      <Checkbox id={id} className="mt-0.5" checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <label htmlFor={id} className="text-sm leading-snug">{children}</label>
    </div>
  );
}

function DocLink({ slug, children }: { slug: string; children: React.ReactNode }) {
  return <a href={`/juridico/${slug}`} target="_blank" rel="noopener noreferrer" className="font-medium underline underline-offset-2">{children}</a>;
}

function Field({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}
