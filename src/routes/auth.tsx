import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Eye, EyeOff } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { emailReturnUrl, normalizeEmailCode, passwordLogin, safeAccountRedirect } from "@/lib/account-auth";
import { authLinkOrigin, isNativeApp } from "@/lib/native-app";
import { useQuery } from "@tanstack/react-query";
import { HCaptchaField, type HCaptchaHandle } from "@/components/app/HCaptchaField";
import { captchaErrorMessage, hcaptchaSiteKey, withCaptcha } from "@/lib/hcaptcha";
import { PasswordRules } from "@/components/app/PasswordRules";
import { storedReferral } from "@/lib/referral";
import { authPasswordMessage, PASSWORD_MIN, passwordError } from "@/lib/password-policy";

// Site Key pública do hCaptcha (VITE_HCAPTCHA_SITE_KEY). Sem ela, o login funciona como antes, sem captcha.
const CAPTCHA_SITE_KEY = hcaptchaSiteKey();

export const Route = createFileRoute("/auth")({
  validateSearch: (search: Record<string, unknown>): { redirect?: string | undefined; modo?: "cadastro" | undefined } => {
    const r = search["redirect"];
    return { redirect: safeAccountRedirect(r), modo: search["modo"] === "cadastro" ? "cadastro" : undefined };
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
  const { redirect: redirectTo, modo } = Route.useSearch();
  const native = isNativeApp();
  const [tab, setTab] = useState(modo === "cadastro" ? "signup" : "login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");
  // Token do hCaptcha: vale para uma única chamada ao Supabase Auth; é renovado depois de cada tentativa.
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const captchaRef = useRef<HCaptchaHandle>(null);

  /** Sem a caixa "Sou humano" marcada, nem chama o Supabase (ele recusaria). */
  function captchaMissing() {
    if (!CAPTCHA_SITE_KEY || captchaToken) return false;
    toast.error("Marque a caixa “Sou humano” para continuar.");
    return true;
  }
  /** Depois de cada tentativa: novo desafio e mensagem clara se o captcha foi recusado. */
  function afterAuthCall(error: { message: string } | null) {
    if (CAPTCHA_SITE_KEY) captchaRef.current?.reset();
    return error ? captchaErrorMessage(error.message) ?? error.message : "";
  }
  const captcha = CAPTCHA_SITE_KEY ? <HCaptchaField ref={captchaRef} siteKey={CAPTCHA_SITE_KEY} onToken={setCaptchaToken} /> : null;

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
    if (busy || captchaMissing()) return;
    setBusy(true);
    const { error } = await passwordLogin(email, password, (credentials) =>
      supabase.auth.signInWithPassword({ ...credentials, options: withCaptcha({}, captchaToken) }));
    setBusy(false);
    const message = afterAuthCall(error);
    if (error) { toast.error(error.message === "Invalid login credentials" ? "E-mail ou senha incorretos." : message); return; }
    navigate({ href: dest() });
  }

  async function onSignup(e: FormEvent) {
    e.preventDefault();
    const weak = passwordError(password);
    if (weak) { toast.error(weak); return; }
    if (busy || captchaMissing()) return;
    sessionStorage.setItem("mli.auth.redirect", dest());
    setBusy(true);
    // O comprovante da indicação vai com a conta: vale mesmo se o e-mail for confirmado em outro aparelho.
    const referral = storedReferral();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: withCaptcha({ emailRedirectTo: emailReturnUrl(authLinkOrigin(), dest()), ...(referral ? { data: { referral } } : {}) }, captchaToken),
    });
    setBusy(false);
    const message = afterAuthCall(error);
    if (error) { toast.error(authPasswordMessage(error) ?? message); return; }
    if (data.session) navigate({ href: dest() });
    else setNotice(native ? "Enviamos um link de confirmação para o seu e-mail. Ele abre no navegador; depois de confirmar, volte aqui e entre." : "Enviamos um link de confirmação para o seu e-mail. Confirme para entrar.");
  }

  async function onForgot(e: FormEvent) {
    e.preventDefault();
    if (busy || captchaMissing()) return;
    setBusy(true);
    const { error } = await supabase.auth.resetPasswordForEmail(email, withCaptcha({
      redirectTo: `${authLinkOrigin()}/reset-password?redirect=${encodeURIComponent(dest())}`,
    }, captchaToken));
    setBusy(false);
    const message = afterAuthCall(error);
    if (error) { toast.error(message); return; }
    setNotice(native ? "Se houver uma conta com este e-mail, você receberá um link para criar nova senha. Ele abre no navegador; depois entre aqui com a nova senha." : "Se houver uma conta com este e-mail, você receberá um link para criar nova senha.");
  }

  // Login por e-mail sem senha: o link volta para a mesma origem (/auth → /app); o código do e-mail
  // entra direto aqui e não depende do endereço de retorno (útil no iPhone pela rede local).
  async function onEmailLink(e: FormEvent) {
    e.preventDefault();
    if (busy || captchaMissing()) return;
    sessionStorage.setItem("mli.auth.redirect", dest());
    setBusy(true);
    const { error } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: withCaptcha({ emailRedirectTo: emailReturnUrl(authLinkOrigin(), dest()), shouldCreateUser: false }, captchaToken),
    });
    setBusy(false);
    const message = afterAuthCall(error);
    if (error) { toast.error(error.message.includes("Signups not allowed") ? "Não há conta com este e-mail." : message); return; }
    setCodeSent(true);
    setNotice(native ? "Enviamos um e-mail de acesso. Digite abaixo o código do e-mail." : "Enviamos um e-mail de acesso. Toque no link neste mesmo aparelho ou digite abaixo o código do e-mail.");
  }

  async function onEmailCode(e: FormEvent) {
    e.preventDefault();
    const token = normalizeEmailCode(code);
    if (!token) { toast.error("Digite o código numérico do e-mail."); return; }
    if (busy || captchaMissing()) return;
    setBusy(true);
    const { error } = await supabase.auth.verifyOtp({ email: email.trim(), token, type: "email", options: withCaptcha({}, captchaToken) });
    setBusy(false);
    const message = afterAuthCall(error);
    if (error) { toast.error(captchaErrorMessage(error.message) ? message : "Código inválido ou expirado. Peça um novo e-mail."); return; }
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
                {captcha}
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
                <Field label="Senha" id="spassword"><Input id="spassword" type="password" autoComplete="new-password" required minLength={PASSWORD_MIN} aria-describedby="spassword-rules" value={password} onChange={(e) => setPassword(e.target.value)} /><PasswordRules id="spassword-rules" password={password} /></Field>
                {captcha}
                <Button className="w-full" disabled={busy}>{busy ? "Criando…" : "Criar conta"}</Button>
              </form>
            </TabsContent>
            <TabsContent value="email">
              {!codeSent ? (
                <form onSubmit={onEmailLink} className="mt-4 space-y-4">
                  <Field label="E-mail da conta" id="oemail"><Input id="oemail" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
                  {captcha}
                  <Button className="w-full" disabled={busy}>{busy ? "Enviando…" : "Enviar link de acesso"}</Button>
                  <button type="button" className="w-full text-center text-sm text-muted-foreground hover:underline" onClick={() => setTab("login")}>Voltar</button>
                </form>
              ) : (
                <form onSubmit={onEmailCode} className="mt-4 space-y-4">
                  <Field label="Código do e-mail" id="ocode"><Input id="ocode" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} /></Field>
                  {captcha}
                  <Button className="w-full" disabled={busy}>{busy ? "Entrando…" : "Entrar com o código"}</Button>
                  <button type="button" className="w-full text-center text-sm text-muted-foreground hover:underline" onClick={() => setCodeSent(false)}>Enviar outro e-mail</button>
                </form>
              )}
            </TabsContent>
            <TabsContent value="forgot">
              <form onSubmit={onForgot} className="mt-4 space-y-4">
                <Field label="E-mail da conta" id="femail"><Input id="femail" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
                {captcha}
                <Button className="w-full" disabled={busy}>Enviar link</Button>
                <button type="button" className="w-full text-center text-sm text-muted-foreground hover:underline" onClick={() => setTab("login")}>Voltar</button>
              </form>
            </TabsContent>
          </Tabs>
          {/* No app, o Google recusa login dentro do app; volta quando houver o retorno por link universal. */}
          {!native && <>
          <div className="my-6 flex items-center gap-3 text-xs text-muted-foreground"><div className="h-px flex-1 bg-border" />ou<div className="h-px flex-1 bg-border" /></div>
          <div className="space-y-2">
            <Button variant="outline" className="w-full" onClick={() => oauth("google")}>Continuar com Google</Button>
          </div>
          </>}
        </div>
      </div>
    </div>
  );
}

function Field({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}
