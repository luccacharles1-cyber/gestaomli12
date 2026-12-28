// Google Contatos — SOMENTE SERVIDOR. Fala com o Google (OAuth + People API) usando os tokens de
// google_contacts_credentials (lidos só com service_role; nunca vão para o navegador).
// Grava apenas nome e telefone. A fila vem do banco (google_contacts_claim) e cada resultado volta
// por google_contacts_finish, então a sincronização nunca participa do recebimento da mensagem.
import {
  GOOGLE_CONTACTS_SCOPE,
  GOOGLE_REVOKE_URL,
  GOOGLE_TOKEN_URL,
  PEOPLE_API,
  contactName,
  decodeIdToken,
  googlePhoneKey,
  indexContacts,
  type GooglePerson,
} from "./google-contacts";
import { dbError } from "@/lib/public-error";

type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- cliente admin do Supabase (service role)
type Admin = any;

/** Acesso recusado pelo Google (revogado, senha trocada, permissão de Contatos retirada). */
export class GoogleAuthError extends Error {}
/** O Google recusou ou falhou com resposta (nada foi gravado). */
export class GoogleHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}
/** Sem resposta (rede/tempo esgotado): a gravação pode ter acontecido. */
export class GoogleUncertainError extends Error {}

async function googleFetch(f: typeof fetch, url: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; body: Record<string, unknown> | null }> {
  let res: Response;
  try {
    res = await f(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new GoogleUncertainError(`Sem resposta do Google: ${e instanceof Error ? e.message : String(e)}`);
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, body };
}

function googleError(status: number, body: Record<string, unknown> | null): Error {
  const err = body?.["error"];
  const msg =
    typeof err === "string"
      ? `${err}${body?.["error_description"] ? `: ${String(body["error_description"])}` : ""}`
      : ((err as { message?: string } | undefined)?.message ?? `HTTP ${status}`);
  if (status === 401 || err === "invalid_grant" || (status === 403 && /scope|permission/i.test(msg)))
    return new GoogleAuthError(`O Google recusou o acesso (${msg}). O proprietário precisa reconectar a conta Google.`);
  return new GoogleHttpError(`Google: ${msg}`, status);
}

/** Troca o código do login pelos tokens e identifica a conta Google. */
export async function exchangeGoogleCode(
  f: typeof fetch,
  a: { code: string; clientId: string; clientSecret: string; redirectUri: string },
): Promise<{ sub: string; email: string | null; refreshToken: string; accessToken: string; expiresAt: string }> {
  const r = await googleFetch(
    f,
    GOOGLE_TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: a.code, client_id: a.clientId, client_secret: a.clientSecret, redirect_uri: a.redirectUri, grant_type: "authorization_code" }),
    },
    15000,
  );
  if (r.status !== 200 || !r.body) throw googleError(r.status, r.body);
  const scopes = String(r.body["scope"] ?? "").split(/\s+/);
  if (!scopes.includes(GOOGLE_CONTACTS_SCOPE))
    throw new Error("A permissão de Contatos não foi concedida. Conecte de novo e marque a caixa “Ver, editar… seus contatos”.");
  const who = decodeIdToken(r.body["id_token"] as string | undefined);
  if (!who) throw new Error("O Google não informou qual conta foi conectada.");
  const refreshToken = r.body["refresh_token"];
  if (typeof refreshToken !== "string" || !refreshToken)
    throw new Error("O Google não devolveu o acesso permanente. Remova o app em myaccount.google.com/permissions e conecte de novo.");
  return {
    sub: who.sub,
    email: who.email,
    refreshToken,
    accessToken: String(r.body["access_token"] ?? ""),
    expiresAt: new Date(Date.now() + Number(r.body["expires_in"] ?? 3600) * 1000).toISOString(),
  };
}

/** Token de acesso válido da loja (renova com o refresh token e guarda o novo). */
export async function storeAccessToken(
  admin: Admin,
  f: typeof fetch,
  storeId: string,
  creds: { clientId: string; clientSecret: string },
): Promise<string> {
  const c = await admin.from("google_contacts_credentials").select("refresh_token, access_token, access_expires_at").eq("store_id", storeId).maybeSingle();
  if (c.error) throw dbError("google-contacts", c.error);
  if (!c.data) throw new GoogleAuthError("Credencial do Google ausente. O proprietário precisa conectar a conta Google.");
  const exp = c.data.access_expires_at ? Date.parse(c.data.access_expires_at) : 0;
  if (c.data.access_token && exp - Date.now() > 120_000) return c.data.access_token as string;
  const r = await googleFetch(
    f,
    GOOGLE_TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: creds.clientId, client_secret: creds.clientSecret, refresh_token: c.data.refresh_token, grant_type: "refresh_token" }),
    },
    15000,
  );
  if (r.status !== 200 || !r.body?.["access_token"]) throw googleError(r.status, r.body);
  const token = String(r.body["access_token"]);
  await admin
    .from("google_contacts_credentials")
    .update({
      access_token: token,
      access_expires_at: new Date(Date.now() + Number(r.body["expires_in"] ?? 3600) * 1000).toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("store_id", storeId);
  return token;
}

/** Revoga o acesso no Google (ao desconectar). Falha aqui não impede desconectar. */
export async function revokeGoogleToken(f: typeof fetch, token: string): Promise<void> {
  await googleFetch(f, `${GOOGLE_REVOKE_URL}?${new URLSearchParams({ token })}`, { method: "POST" }, 10000).catch(() => undefined);
}

/** Todos os contatos da agenda (nome + telefones), página a página. */
export async function listGoogleContacts(f: typeof fetch, token: string, timeoutMs = 15000): Promise<GooglePerson[]> {
  const out: GooglePerson[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 50; page++) {
    const q = new URLSearchParams({ personFields: "names,phoneNumbers", pageSize: "1000", sortOrder: "LAST_MODIFIED_DESCENDING" });
    if (pageToken) q.set("pageToken", pageToken);
    const r = await googleFetch(f, `${PEOPLE_API}/people/me/connections?${q}`, { headers: { Authorization: `Bearer ${token}` } }, timeoutMs);
    if (r.status !== 200) throw googleError(r.status, r.body);
    out.push(...(((r.body?.["connections"] as GooglePerson[] | undefined) ?? [])));
    pageToken = r.body?.["nextPageToken"] as string | undefined;
    if (!pageToken) break;
  }
  return out;
}

/** Cria o contato com nome e telefone (nada além disso). */
export async function createGoogleContact(f: typeof fetch, token: string, name: string, phoneE164: string, timeoutMs = 15000): Promise<string> {
  const r = await googleFetch(
    f,
    `${PEOPLE_API}/people:createContact?personFields=names`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ names: [{ givenName: name }], phoneNumbers: [{ value: phoneE164, type: "mobile" }] }),
    },
    timeoutMs,
  );
  if (r.status !== 200 || typeof r.body?.["resourceName"] !== "string") throw googleError(r.status, r.body);
  return r.body["resourceName"] as string;
}

export type ClaimedContact = {
  id: string;
  store_id: string;
  google_sub: string;
  phone_e164: string;
  attempt: number;
  uncertain: boolean;
  client_id: string | null;
  crm_name: string | null;
  profile_name: string | null;
};

export type SyncDeps = {
  rpc: Rpc;
  fetch: typeof fetch;
  /** Token de acesso da conta Google da loja (lança GoogleAuthError se revogado). */
  accessToken: (storeId: string) => Promise<string>;
  storeId?: string;
  limit?: number;
  timeoutMs?: number;
};

export type SyncResult = { claimed: number; created: number; existing: number; failed: number; uncertain: number; expired: number };

/**
 * Uma rodada: reivindica a fila, e por loja lê a agenda uma vez, vincula quem já está salvo
 * (preservando o nome da agenda) e cria só quem falta. Cada telefone é uma linha travada no banco,
 * então rodadas paralelas e mensagens repetidas não criam o mesmo contato duas vezes. Se o Google não
 * responder a uma criação, o item volta como "incerto" e, na próxima rodada, a agenda é lida de novo
 * antes de qualquer criação.
 */
export async function runGoogleContactsSync(d: SyncDeps): Promise<SyncResult> {
  const claim = await d.rpc("google_contacts_claim", { _store: d.storeId ?? null, _limit: d.limit ?? 25 });
  if (claim.error) throw new Error(`google_contacts_claim: ${claim.error.message}`);
  const items = (claim.data ?? []) as ClaimedContact[];
  const out: SyncResult = { claimed: items.length, created: 0, existing: 0, failed: 0, uncertain: 0, expired: 0 };
  const finish = async (it: ClaimedContact, result: "criado" | "existente" | "erro" | "incerto" | "expirado", extra: { resource?: string; name?: string | null; error?: string } = {}) => {
    out[({ criado: "created", existente: "existing", erro: "failed", incerto: "uncertain", expirado: "expired" } as const)[result]]++;
    const r = await d.rpc("google_contacts_finish", {
      _id: it.id,
      _result: result,
      _resource: extra.resource ?? null,
      _name: extra.name ?? null,
      _client: it.client_id,
      _error: extra.error ?? null,
    });
    if (r.error) console.error("[google-contacts] falha ao registrar resultado", it.id, r.error.message);
  };
  const failAll = async (list: ClaimedContact[], e: unknown) => {
    for (const it of list)
      await finish(it, e instanceof GoogleAuthError ? "expirado" : "erro", { error: e instanceof Error ? e.message : String(e) });
  };

  const byStore = new Map<string, ClaimedContact[]>();
  for (const it of items) byStore.set(it.store_id, [...(byStore.get(it.store_id) ?? []), it]);

  for (const [storeId, list] of byStore) {
    let token: string;
    let index: Map<string, { resourceName: string; name: string | null }>;
    try {
      token = await d.accessToken(storeId);
      index = indexContacts(await listGoogleContacts(d.fetch, token, d.timeoutMs));
    } catch (e) {
      // Sem token ou sem conseguir LER a agenda, nada é criado (evita duplicar às cegas).
      await failAll(list, e);
      continue;
    }
    for (let i = 0; i < list.length; i++) {
      const it = list[i]!;
      const key = googlePhoneKey(it.phone_e164);
      const found = key ? index.get(key) : undefined;
      if (found) {
        await finish(it, "existente", { resource: found.resourceName, name: found.name });
        continue;
      }
      const name = contactName(it.crm_name, it.profile_name, it.phone_e164);
      try {
        const resource = await createGoogleContact(d.fetch, token, name, it.phone_e164, d.timeoutMs);
        if (key) index.set(key, { resourceName: resource, name });
        await finish(it, "criado", { resource, name });
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        if (e instanceof GoogleAuthError) {
          await failAll(list.slice(i), e);
          break;
        }
        await finish(it, e instanceof GoogleUncertainError ? "incerto" : "erro", { error });
      }
    }
  }
  return out;
}

/** Confere se o acesso ainda vale (lê 1 contato). Devolve o total de contatos da agenda. */
export async function checkGoogleAccess(f: typeof fetch, token: string): Promise<number> {
  const r = await googleFetch(f, `${PEOPLE_API}/people/me/connections?personFields=names&pageSize=1`, { headers: { Authorization: `Bearer ${token}` } }, 15000);
  if (r.status !== 200) throw googleError(r.status, r.body);
  return Number(r.body?.["totalPeople"] ?? r.body?.["totalItems"] ?? 0);
}

/** Rodada completa com o cliente admin (tarefa agendada, botão "Sincronizar agora" e script). */
export async function runGoogleContactsSyncWithAdmin(admin: Admin, env: Record<string, string | undefined>, storeId?: string): Promise<SyncResult> {
  const clientId = env["GOOGLE_CLIENT_ID"]?.trim();
  const clientSecret = env["GOOGLE_CLIENT_SECRET"]?.trim();
  if (!clientId || !clientSecret) throw new Error("Google não configurado no servidor (GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET).");
  return runGoogleContactsSync({
    rpc: (fn, args) => admin.rpc(fn, args),
    fetch,
    accessToken: (s) => storeAccessToken(admin, fetch, s, { clientId, clientSecret }),
    ...(storeId ? { storeId } : {}),
  });
}
