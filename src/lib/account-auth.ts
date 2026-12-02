import type { QueryClient } from "@tanstack/react-query";

export function safeAccountRedirect(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u0020]/.test(value)) return undefined;
  return value;
}

/**
 * Endereço de retorno dos links de e-mail (login, confirmação): a origem pela qual o usuário abriu o
 * Gestão (localhost, IP da rede ou o site publicado) + /auth, levando o destino interno (padrão /app).
 * O Supabase só usa esse endereço se ele estiver autorizado em Redirect URLs; senão cai na Site URL.
 */
export function emailReturnUrl(origin: string, destination?: string): string {
  return `${origin.replace(/\/+$/, "")}/auth?redirect=${encodeURIComponent(safeAccountRedirect(destination) ?? "/app")}`;
}

/** Código numérico enviado no e-mail de login (o Supabase usa 6 a 10 dígitos). */
export function normalizeEmailCode(value: string): string | null {
  const digits = value.replace(/\D/g, "");
  return digits.length >= 6 && digits.length <= 10 ? digits : null;
}

export async function passwordLogin(
  email: string,
  password: string,
  signIn: (credentials: { email: string; password: string }) => Promise<{ error: { message: string } | null }>,
) {
  if (!email.trim() || !password) return { error: { message: "Informe seu e-mail e sua senha." } };
  return signIn({ email: email.trim(), password });
}

export async function endAccountSession(
  queryClient: Pick<QueryClient, "cancelQueries" | "clear">,
  signOut: () => Promise<{ error: { message: string } | null }>,
  clearLocalAccount: () => void,
  returnToLogin: () => void | Promise<unknown>,
) {
  await queryClient.cancelQueries();
  queryClient.clear();
  const { error } = await signOut();
  if (error) throw new Error(error.message);
  clearLocalAccount();
  await returnToLogin();
}