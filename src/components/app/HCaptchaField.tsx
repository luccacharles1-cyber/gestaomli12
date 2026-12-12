import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { loadHCaptcha } from "@/lib/hcaptcha";
import { useTheme } from "@/lib/theme";

export type HCaptchaHandle = { reset: () => void };

/**
 * Caixa "Sou humano" do hCaptcha. Cada token vale para uma única chamada de login/cadastro: depois de
 * cada tentativa a tela chama reset(). Ao expirar, o token é descartado.
 */
export const HCaptchaField = forwardRef<HCaptchaHandle, { siteKey: string; onToken: (token: string | null) => void }>(
  function HCaptchaField({ siteKey, onToken }, ref) {
    const box = useRef<HTMLDivElement>(null);
    const widget = useRef<string | null>(null);
    const tokenCb = useRef(onToken);
    tokenCb.current = onToken;
    const [theme] = useTheme();
    const [error, setError] = useState<string | null>(null);

    useImperativeHandle(ref, () => ({
      reset: () => {
        tokenCb.current(null);
        if (widget.current !== null) window.hcaptcha?.reset(widget.current);
      },
    }));

    useEffect(() => {
      let cancelled = false;
      setError(null);
      loadHCaptcha()
        .then((api) => {
          if (cancelled || !box.current) return;
          box.current.innerHTML = "";
          // A caixa normal tem 302 px; em telas estreitas (ex.: iPhone SE) usa o formato compacto.
          const width = box.current.parentElement?.clientWidth ?? 320;
          widget.current = api.render(box.current, {
            sitekey: siteKey,
            size: width < 304 ? "compact" : "normal",
            theme: theme === "dark" ? "dark" : "light",
            callback: (t: string) => tokenCb.current(t),
            "expired-callback": () => tokenCb.current(null),
            "chalexpired-callback": () => tokenCb.current(null),
            "error-callback": () => { tokenCb.current(null); setError("Falha na verificação. Tente marcar de novo."); },
          });
        })
        .catch((e: Error) => { if (!cancelled) setError(e.message); });
      return () => {
        cancelled = true;
        tokenCb.current(null);
        if (widget.current !== null) {
          try { window.hcaptcha?.remove(widget.current); } catch { /* já removido */ }
          widget.current = null;
        }
      };
    }, [siteKey, theme]);

    return (
      <div className="flex min-h-[78px] w-full flex-col items-center justify-center">
        <div ref={box} />
        {error && <p className="mt-1 text-center text-xs text-destructive" role="alert">{error}</p>}
      </div>
    );
  },
);
