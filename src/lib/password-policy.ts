// Regras de senha iguais às do Supabase Auth (Authentication → Policies): mínimo de 8 caracteres, com letra
// maiúscula, letra minúscula e número. O Supabase conta só A–Z, a–z e 0–9, então letras acentuadas não valem.
// A conferência aqui é só para avisar antes; quem garante é o Supabase.

export const PASSWORD_MIN = 8;

export const PASSWORD_RULES = [
  {
    id: "len",
    label: `Pelo menos ${PASSWORD_MIN} caracteres`,
    ok: (p: string) => p.length >= PASSWORD_MIN,
  },
  { id: "upper", label: "Uma letra maiúscula (A–Z)", ok: (p: string) => /[A-Z]/.test(p) },
  { id: "lower", label: "Uma letra minúscula (a–z)", ok: (p: string) => /[a-z]/.test(p) },
  { id: "digit", label: "Um número (0–9)", ok: (p: string) => /[0-9]/.test(p) },
] as const;

export const PASSWORD_HINT = `A senha precisa ter pelo menos ${PASSWORD_MIN} caracteres, com letra maiúscula, letra minúscula e número.`;

/** null = senha aceita; senão, a mensagem dizendo o que falta. */
export function passwordError(p: string): string | null {
  const missing = PASSWORD_RULES.filter((r) => !r.ok(p)).map(
    (r) => r.label.charAt(0).toLowerCase() + r.label.slice(1),
  );
  if (!missing.length) return null;
  return `A senha precisa ter: ${missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(", ")} e ${missing.at(-1)}`}.`;
}

/** Traduz a recusa de senha do Supabase; null quando o erro é de outro tipo. */
export function authPasswordMessage(
  error: { message?: string | undefined; code?: string | undefined } | null | undefined,
): string | null {
  if (!error) return null;
  const code = error.code ?? "";
  const msg = error.message ?? "";
  if (code === "same_password" || /different from the old password/i.test(msg))
    return "A nova senha precisa ser diferente da atual.";
  if (
    code === "weak_password" ||
    /^Password should/i.test(msg) ||
    /password.*(weak|short|character)/i.test(msg)
  )
    return PASSWORD_HINT;
  return null;
}
