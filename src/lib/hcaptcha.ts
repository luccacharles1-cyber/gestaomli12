// hCaptcha para o login do Supabase Auth (proteção contra robôs).
// Só a Site Key (pública) fica no navegador, em VITE_HCAPTCHA_SITE_KEY. A Secret Key fica apenas no
// painel do Supabase (Authentication → Attack Protection), que valida o captchaToken de cada chamada.

/** Site Key configurada; vazia/ inválida = captcha desligado (o login segue como antes). */
export function hcaptchaSiteKey(raw: unknown = import.meta.env["VITE_HCAPTCHA_SITE_KEY"]): string | null {
  if (typeof raw !== "string") return null;
  const key = raw.trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key) ? key : null;
}

export const HCAPTCHA_SCRIPT = "https://js.hcaptcha.com/1/api.js?render=explicit&recaptchacompat=off&hl=pt-BR";

export type HCaptchaApi = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id?: string) => void;
  remove: (id?: string) => void;
};

declare global {
  interface Window {
    hcaptcha?: HCaptchaApi;
  }
}

let loading: Promise<HCaptchaApi> | null = null;

/** Carrega o script oficial uma única vez (só na tela de login). */
export function loadHCaptcha(): Promise<HCaptchaApi> {
  if (typeof window === "undefined") return Promise.reject(new Error("hCaptcha só roda no navegador."));
  if (window.hcaptcha) return Promise.resolve(window.hcaptcha);
  if (loading) return loading;
  loading = new Promise<HCaptchaApi>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = HCAPTCHA_SCRIPT;
    s.async = true;
    s.defer = true;
    s.onload = () => (window.hcaptcha ? resolve(window.hcaptcha) : reject(new Error("hCaptcha indisponível.")));
    s.onerror = () => {
      loading = null;
      s.remove();
      reject(new Error("Não foi possível carregar a verificação. Confira a internet e tente de novo."));
    };
    document.head.appendChild(s);
  });
  return loading;
}

/** Opções das chamadas do Supabase: só inclui captchaToken quando há um. */
export function withCaptcha<T extends object>(options: T, token: string | null): T & { captchaToken?: string } {
  return token ? { ...options, captchaToken: token } : options;
}

/** Mensagem do Supabase sobre captcha recusado → texto em português. */
export function captchaErrorMessage(message: string): string | null {
  return /captcha/i.test(message) ? "A verificação de segurança expirou ou falhou. Marque de novo a caixa “Sou humano” e tente outra vez." : null;
}
