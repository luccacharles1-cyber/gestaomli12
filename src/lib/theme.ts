import { useCallback, useSyncExternalStore } from "react";

// Tema claro/escuro do app. O padrão é o escuro (azul-marinho com dourado); a escolha fica no navegador
// (localStorage) e é aplicada com a classe `dark` no <html>; todas as telas usam as variáveis de src/styles.css.

export type Theme = "light" | "dark";
export const THEME_KEY = "mli.theme";
const EVENT = "mli-theme";
const THEME_COLOR: Record<Theme, string> = { light: "#f3f1ec", dark: "#262c3b" };

export function parseTheme(value: unknown): Theme {
  return value === "light" ? "light" : "dark";
}

export function readTheme(): Theme {
  try { return parseTheme(localStorage.getItem(THEME_KEY)); } catch { return "dark"; }
}

export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.classList.toggle("dark", theme === "dark");
  root.style.colorScheme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLOR[theme]);
}

export function setTheme(theme: Theme) {
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* navegação privada: vale só nesta aba */ }
  applyTheme(theme);
  window.dispatchEvent(new Event(EVENT));
}

/** Script inline do <head>: aplica o tema salvo antes da primeira pintura (sem piscar). */
export const THEME_BOOT_SCRIPT = `(function(){try{var t=localStorage.getItem(${JSON.stringify(THEME_KEY)})==="light"?"light":"dark";var r=document.documentElement;if(t==="dark")r.classList.add("dark");r.style.colorScheme=t;var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute("content",t==="dark"?${JSON.stringify(THEME_COLOR.dark)}:${JSON.stringify(THEME_COLOR.light)})}catch(e){var d=document.documentElement;d.classList.add("dark");d.style.colorScheme="dark"}})();`;

function subscribe(cb: () => void) {
  const onStorage = (e: StorageEvent) => { if (e.key === THEME_KEY) { applyTheme(readTheme()); cb(); } };
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", onStorage);
  return () => { window.removeEventListener(EVENT, cb); window.removeEventListener("storage", onStorage); };
}

/** Tema atual e a função para trocá-lo (outras abas abertas acompanham a troca). */
export function useTheme(): [Theme, (t: Theme) => void] {
  const theme = useSyncExternalStore(subscribe, readTheme, () => "dark" as Theme);
  return [theme, useCallback((t: Theme) => setTheme(t), [])];
}
