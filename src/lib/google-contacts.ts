// Google Contatos — regras puras (sem rede), usadas no servidor e nos testes.
import { phoneKey } from "./whatsapp";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const PEOPLE_API = "https://people.googleapis.com/v1";
/** Contatos (ler e criar) + identificação da conta (openid/email). Nada além disso. */
export const GOOGLE_CONTACTS_SCOPE = "https://www.googleapis.com/auth/contacts";
export const GOOGLE_SCOPES = ["openid", "email", GOOGLE_CONTACTS_SCOPE];

type Env = Record<string, string | undefined>;

/** Configuração do OAuth do Google no servidor. A volta do login é sempre /api/public/google/callback. */
export function googleEnv(env: Env) {
  const clientId = env["GOOGLE_CLIENT_ID"]?.trim();
  const clientSecret = env["GOOGLE_CLIENT_SECRET"]?.trim();
  const base = (env["GOOGLE_OAUTH_REDIRECT_BASE_URL"] || env["VITE_PUBLIC_APP_URL"] || "").trim().replace(/\/+$/, "");
  return {
    clientId,
    clientSecret,
    redirectUri: base ? `${base}/api/public/google/callback` : null,
    appBase: base || null,
    ready: Boolean(clientId && clientSecret && base),
  };
}

export function googleAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    access_type: "offline", // refresh token: a sincronização roda sem ninguém logado
    prompt: "consent select_account", // sempre devolve o refresh token e deixa escolher a conta
    include_granted_scopes: "false",
    state,
  });
  return `${GOOGLE_AUTH_URL}?${q}`;
}

/** Dados do id_token (recebido direto do Google por HTTPS, então não precisa validar a assinatura). */
export function decodeIdToken(idToken: string | undefined): { sub: string; email: string | null } | null {
  const part = idToken?.split(".")[1];
  if (!part) return null;
  try {
    const json = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((part.length + 3) % 4)), (c) => c.charCodeAt(0)),
      ),
    ) as { sub?: unknown; email?: unknown };
    return typeof json.sub === "string" && json.sub ? { sub: json.sub, email: typeof json.email === "string" ? json.email : null } : null;
  } catch {
    return null;
  }
}

/**
 * Nome do contato novo: o nome cadastrado no CRM; senão o do perfil do WhatsApp; senão
 * "Cliente WhatsApp" + os 4 últimos dígitos do número.
 */
export function contactName(crmName: string | null | undefined, profileName: string | null | undefined, phoneE164: string): string {
  const crm = (crmName ?? "").trim();
  if (crm) return crm.slice(0, 200);
  const profile = (profileName ?? "").trim();
  if (profile) return profile.slice(0, 200);
  return `Cliente WhatsApp ${phoneE164.replace(/\D/g, "").slice(-4)}`;
}

/**
 * Chave para achar um telefone já salvo na agenda, em qualquer formato que a pessoa digitou
 * ("+55 11 98765-4321", "(11) 98765-4321", "011987654321", com ou sem o nono dígito).
 * Igual à chave do WhatsApp (55 + DDD + 8 últimos dígitos) para números brasileiros.
 */
export function googlePhoneKey(value: string | null | undefined): string | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  let d = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) {
    if (d.length < 8) return null;
    // Já tem DDI: só números brasileiros passam pela chave do nono dígito.
    return d.startsWith("55") ? (phoneKey(d) ?? d) : d;
  }
  d = d.replace(/^0+/, ""); // zero de discagem do DDD ou 00 internacional
  if (d.length < 8) return null;
  return phoneKey(d) ?? d;
}

export type GooglePerson = {
  resourceName: string;
  names?: Array<{ displayName?: string; unstructuredName?: string; givenName?: string }>;
  phoneNumbers?: Array<{ value?: string; canonicalForm?: string }>;
};

/** Índice telefone → contato da agenda (o primeiro contato com o número vence). */
export function indexContacts(people: GooglePerson[]): Map<string, { resourceName: string; name: string | null }> {
  const idx = new Map<string, { resourceName: string; name: string | null }>();
  for (const p of people) {
    const name = p.names?.[0]?.displayName ?? p.names?.[0]?.unstructuredName ?? p.names?.[0]?.givenName ?? null;
    for (const ph of p.phoneNumbers ?? []) {
      for (const v of [ph.canonicalForm, ph.value]) {
        const k = googlePhoneKey(v);
        if (k && !idx.has(k)) idx.set(k, { resourceName: p.resourceName, name });
      }
    }
  }
  return idx;
}

export const SYNC_STATUS_LABEL: Record<string, string> = {
  pendente: "Na fila",
  processando: "Enviando",
  criado: "Criado no Google",
  existente: "Já estava na agenda",
  erro: "Com erro",
  sem_telefone: "Sem telefone",
};
