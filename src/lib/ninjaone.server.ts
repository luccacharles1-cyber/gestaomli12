/**
 * NinjaOne (MDM/RMM) — cliente SOMENTE LEITURA, executado apenas no servidor.
 *
 * Conferido na especificação oficial "NinjaOne Public API 2.0" (2.0.9):
 *   - Token OAuth 2 (client credentials): POST {base}/ws/oauth/token, form-urlencoded, escopo "monitoring".
 *   - GET /v2/organizations            (pageSize, after = último id da página anterior)
 *   - GET /v2/organization/{id}/devices (pageSize, after = último id de dispositivo)
 *   - GET /v2/policies                 (lista única; a API não lê nem altera as restrições de uma política)
 *
 * Segredos vêm só de variáveis de ambiente do servidor (NINJAONE_BASE_URL, NINJAONE_CLIENT_ID,
 * NINJAONE_CLIENT_SECRET). O token fica em memória e é reaproveitado até 60 s antes de expirar; nunca é
 * registrado em log nem devolvido ao navegador. Nenhum comando de dispositivo é implementado aqui.
 */

export type NinjaEnv = Record<string, string | undefined>;

export type NinjaConfig = { baseUrl: string; clientId: string; clientSecret: string };

export class NinjaError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "NinjaError";
  }
}

const ALLOWED_HOST = /(^|\.)(ninjarmm\.com|ninjaone\.com)$/i;

/** Lê e valida a configuração. Sem os três valores, a integração fica "não configurada". */
export function ninjaConfig(env: NinjaEnv): NinjaConfig | null {
  const base = env["NINJAONE_BASE_URL"]?.trim();
  const clientId = env["NINJAONE_CLIENT_ID"]?.trim();
  const clientSecret = env["NINJAONE_CLIENT_SECRET"]?.trim();
  if (!base || !clientId || !clientSecret) return null;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new NinjaError("NINJAONE_BASE_URL inválida.");
  }
  // Só HTTPS e só domínios da NinjaOne: o segredo nunca é enviado a outro endereço.
  if (url.protocol !== "https:" || !ALLOWED_HOST.test(url.hostname)) {
    throw new NinjaError("NINJAONE_BASE_URL precisa ser o endereço HTTPS da sua instância NinjaOne.");
  }
  return { baseUrl: url.origin, clientId, clientSecret };
}

type Cached = { key: string; token: string; expiresAt: number };
let cached: Cached | null = null;
let pending: Promise<string> | null = null;
const SAFETY_MS = 60_000;
const TIMEOUT_MS = 20_000;

/** Só para testes. */
export function _resetNinjaToken() {
  cached = null;
  pending = null;
}

async function fetchToken(cfg: NinjaConfig, f: typeof fetch): Promise<Cached> {
  let res: Response;
  try {
    res = await f(`${cfg.baseUrl}/ws/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        scope: "monitoring",
      }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new NinjaError("Não foi possível falar com a NinjaOne (rede ou tempo esgotado).");
  }
  if (res.status === 400 || res.status === 401) {
    throw new NinjaError("A NinjaOne recusou as credenciais (Client ID, Client Secret ou escopo Monitoramento).", res.status);
  }
  if (!res.ok) throw new NinjaError(`A NinjaOne não emitiu o token (HTTP ${res.status}).`, res.status);
  const j = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
  if (!j || typeof j.access_token !== "string" || !j.access_token) {
    throw new NinjaError("Resposta de token inesperada da NinjaOne.");
  }
  const ttl = typeof j.expires_in === "number" && j.expires_in > 0 ? j.expires_in : 3600;
  return { key: `${cfg.baseUrl}|${cfg.clientId}`, token: j.access_token, expiresAt: Date.now() + ttl * 1000 };
}

/** Token reaproveitado até perto do vencimento; chamadas simultâneas compartilham a mesma emissão. */
export async function ninjaToken(cfg: NinjaConfig, f: typeof fetch = fetch): Promise<string> {
  const key = `${cfg.baseUrl}|${cfg.clientId}`;
  if (cached && cached.key === key && cached.expiresAt - SAFETY_MS > Date.now()) return cached.token;
  if (!pending) {
    pending = fetchToken(cfg, f)
      .then((c) => {
        cached = c;
        return c.token;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

async function ninjaGet<T>(cfg: NinjaConfig, path: string, params: Record<string, string | number | undefined>, f: typeof fetch): Promise<T> {
  const url = new URL(path, cfg.baseUrl);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await ninjaToken(cfg, f);
    let res: Response;
    try {
      res = await f(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new NinjaError("Não foi possível falar com a NinjaOne (rede ou tempo esgotado).");
    }
    if (res.status === 401 && attempt === 0) {
      cached = null; // token revogado ou vencido antes da hora: emite outro uma única vez
      continue;
    }
    if (res.status === 401) throw new NinjaError("A NinjaOne recusou o token de acesso.", 401);
    if (res.status === 403) throw new NinjaError("A aplicação NinjaOne não tem permissão para esta consulta (confira o escopo Monitoramento).", 403);
    if (res.status === 404) throw new NinjaError("Recurso não encontrado na NinjaOne.", 404);
    if (res.status === 429) throw new NinjaError("Limite de consultas da NinjaOne atingido. Tente de novo em instantes.", 429);
    if (!res.ok) throw new NinjaError(`A NinjaOne respondeu com erro (HTTP ${res.status}).`, res.status);
    return (await res.json()) as T;
  }
  throw new NinjaError("A NinjaOne recusou o token de acesso.", 401);
}

/** Percorre as páginas (after = último id) com limite de segurança. */
async function pages<T extends { id?: unknown }>(cfg: NinjaConfig, path: string, pageSize: number, maxPages: number, f: typeof fetch): Promise<T[]> {
  const all: T[] = [];
  let after: number | undefined;
  for (let i = 0; i < maxPages; i++) {
    const page = await ninjaGet<unknown>(cfg, path, { pageSize, after }, f);
    if (!Array.isArray(page)) throw new NinjaError("Resposta inesperada da NinjaOne.");
    all.push(...(page as T[]));
    const last = page[page.length - 1] as T | undefined;
    if (page.length < pageSize || typeof last?.id !== "number") return all;
    after = last.id;
  }
  return all;
}

export type NinjaOrganization = { id: number; name: string; description: string | null };

export async function ninjaOrganizations(cfg: NinjaConfig, f: typeof fetch = fetch): Promise<NinjaOrganization[]> {
  const rows = await pages<{ id?: unknown; name?: unknown; description?: unknown }>(cfg, "/v2/organizations", 200, 25, f);
  return rows
    .filter((o): o is { id: number; name?: unknown; description?: unknown } => typeof o.id === "number")
    .map((o) => ({ id: o.id, name: typeof o.name === "string" ? o.name : `Organização ${o.id}`, description: typeof o.description === "string" ? o.description : null }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

export type NinjaDevice = {
  id: number;
  name: string;
  systemName: string | null;
  nodeClass: string | null;
  offline: boolean | null;
  approvalStatus: string | null;
  lastContact: string | null;
  created: string | null;
};

// created / lastContact vêm como número (segundos desde 1970, com fração) na especificação.
const epoch = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? new Date(v * 1000).toISOString() : null);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

/** Dispositivos da organização: só campos de exibição (sem dados personalizados, owner ou rede). */
export async function ninjaOrganizationDevices(cfg: NinjaConfig, organizationId: number, f: typeof fetch = fetch): Promise<NinjaDevice[]> {
  if (!Number.isInteger(organizationId) || organizationId <= 0) throw new NinjaError("Organização inválida.");
  const rows = await pages<Record<string, unknown>>(cfg, `/v2/organization/${organizationId}/devices`, 500, 20, f);
  return rows
    .filter((d) => typeof d["id"] === "number")
    .map((d) => ({
      id: d["id"] as number,
      name: str(d["displayName"]) ?? str(d["systemName"]) ?? `Dispositivo ${d["id"]}`,
      systemName: str(d["systemName"]),
      nodeClass: str(d["nodeClass"]),
      offline: typeof d["offline"] === "boolean" ? (d["offline"] as boolean) : null,
      approvalStatus: str(d["approvalStatus"]),
      lastContact: epoch(d["lastContact"]),
      created: epoch(d["created"]),
    }));
}

export type NinjaPolicy = { id: number; name: string };

/** Políticas para iPhone (nodeClass APPLE_IOS). */
export async function ninjaIosPolicies(cfg: NinjaConfig, f: typeof fetch = fetch): Promise<NinjaPolicy[]> {
  const rows = await ninjaGet<unknown>(cfg, "/v2/policies", {}, f);
  if (!Array.isArray(rows)) throw new NinjaError("Resposta inesperada da NinjaOne.");
  return (rows as Array<Record<string, unknown>>)
    .filter((p) => typeof p["id"] === "number" && p["nodeClass"] === "APPLE_IOS")
    .map((p) => ({ id: p["id"] as number, name: str(p["name"]) ?? `Política ${p["id"]}` }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}
