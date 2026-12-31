/**
 * NinjaOne (MDM/RMM) — executado apenas no servidor. Só lê, com duas exceções: trocar a política de um iPhone e criar a
 * organização exclusiva de uma loja depois do pagamento confirmado (POST /v2/organizations).
 *
 * Conferido na especificação oficial "NinjaOne Public API 2.0" (2.0.9):
 *   - Token OAuth 2 (client credentials): POST {base}/ws/oauth/token, form-urlencoded, escopo "monitoring"
 *     (e "management" só para trocar a política).
 *   - GET /v2/organizations            (pageSize, after = último id da página anterior)
 *   - GET /v2/organization/{id}/devices (pageSize, after = último id de dispositivo)
 *   - GET /v2/policies                 (lista única; a API não lê nem altera as restrições de uma política)
 *   - GET /v2/devices-detailed         (pageSize, after; traz organizationId, policyId e system.serialNumber)
 *   - GET e PATCH /v2/device/{id}      (policyId = política do aparelho, no lugar da política da organização)
 *
 * Segredos vêm só de variáveis de ambiente do servidor (NINJAONE_BASE_URL, NINJAONE_CLIENT_ID,
 * NINJAONE_CLIENT_SECRET). O token fica em memória e é reaproveitado até 60 s antes de expirar; nunca é
 * registrado em log nem devolvido ao navegador. A API não tem comando de bloqueio, apagamento ou Modo Perdido.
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

type Cached = { token: string; expiresAt: number };
/** Leitura usa só "monitoring"; o escopo de gerenciamento é pedido apenas para trocar a política de um aparelho. */
const READ = "monitoring";
const MANAGE = "monitoring management";
const tokens = new Map<string, Cached>();
const pending = new Map<string, Promise<string>>();
const NO_MANAGE = "A aplicação NinjaOne não tem permissão para trocar a política (libere o escopo Gerenciamento).";
const SAFETY_MS = 60_000;
const TIMEOUT_MS = 20_000;

/** Só para testes. */
export function _resetNinjaToken() {
  tokens.clear();
  pending.clear();
}

async function fetchToken(cfg: NinjaConfig, f: typeof fetch, scope: string): Promise<Cached> {
  let res: Response;
  try {
    res = await f(`${cfg.baseUrl}/ws/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        scope,
      }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new NinjaError("Não foi possível falar com a NinjaOne (rede ou tempo esgotado).");
  }
  if (res.status === 400 || res.status === 401) {
    throw new NinjaError(scope === MANAGE ? NO_MANAGE : "A NinjaOne recusou as credenciais (Client ID, Client Secret ou escopo Monitoramento).", res.status);
  }
  if (!res.ok) throw new NinjaError(`A NinjaOne não emitiu o token (HTTP ${res.status}).`, res.status);
  const j = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
  if (!j || typeof j.access_token !== "string" || !j.access_token) {
    throw new NinjaError("Resposta de token inesperada da NinjaOne.");
  }
  const ttl = typeof j.expires_in === "number" && j.expires_in > 0 ? j.expires_in : 3600;
  return { token: j.access_token, expiresAt: Date.now() + ttl * 1000 };
}

/** Token reaproveitado até perto do vencimento; chamadas simultâneas compartilham a mesma emissão. */
export async function ninjaToken(cfg: NinjaConfig, f: typeof fetch = fetch, scope: string = READ): Promise<string> {
  const key = tokenKey(cfg, scope);
  const cached = tokens.get(key);
  if (cached && cached.expiresAt - SAFETY_MS > Date.now()) return cached.token;
  let p = pending.get(key);
  if (!p) {
    p = fetchToken(cfg, f, scope)
      .then((c) => {
        tokens.set(key, c);
        return c.token;
      })
      .finally(() => {
        pending.delete(key);
      });
    pending.set(key, p);
  }
  return p;
}
const tokenKey = (cfg: NinjaConfig, scope: string) => `${cfg.baseUrl}|${cfg.clientId}|${scope}`;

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
      tokens.delete(tokenKey(cfg, READ)); // token revogado ou vencido antes da hora: emite outro uma única vez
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

export type NinjaPhone = { id: number; organizationId: number; policyId: number | null };

/**
 * iPhone da organização com exatamente este número de série. Nenhum, ou mais de um, recusa: na dúvida, nada é alterado.
 */
export async function ninjaFindPhone(cfg: NinjaConfig, organizationId: number, serial: string, f: typeof fetch = fetch): Promise<NinjaPhone> {
  const norm = (v: unknown) => (typeof v === "string" ? v.replace(/[^a-z0-9]/gi, "").toUpperCase() : "");
  const want = norm(serial);
  if (!want) throw new NinjaError("Número de série inválido.");
  const rows = await pages<Record<string, unknown>>(cfg, "/v2/devices-detailed", 500, 20, f);
  const hits = rows.filter((d) => typeof d["id"] === "number" && d["organizationId"] === organizationId && d["nodeClass"] === "APPLE_IOS"
    && norm((d["system"] as Record<string, unknown> | undefined)?.["serialNumber"]) === want);
  if (hits.length === 0) throw new NinjaError("Nenhum iPhone com este número de série na organização vinculada da NinjaOne.");
  if (hits.length > 1) throw new NinjaError("Há mais de um aparelho com este número de série na NinjaOne. Corrija lá antes de continuar.");
  const d = hits[0]!;
  return { id: d["id"] as number, organizationId, policyId: typeof d["policyId"] === "number" ? d["policyId"] : null };
}

/**
 * Cria uma organização (POST /v2/organizations, escopo de gerenciamento; a resposta é OrganizationDetailed, com `id`).
 * Só para a organização exclusiva de uma loja que pagou: quem chama já procurou antes pela marca na descrição.
 * `templateOrganizationId` (opcional) copia as configurações de uma organização modelo, nunca os dispositivos dela.
 * Sem resposta conclusiva (rede, 5xx) lança erro: a próxima tentativa procura pela marca antes de criar de novo.
 */
export async function ninjaCreateOrganization(
  cfg: NinjaConfig,
  org: { name: string; description: string },
  templateOrganizationId: number | null,
  f: typeof fetch = fetch,
): Promise<number | null> {
  const url = new URL("/v2/organizations", cfg.baseUrl);
  if (templateOrganizationId) url.searchParams.set("templateOrganizationId", String(templateOrganizationId));
  const token = await ninjaToken(cfg, f, MANAGE);
  const res = await f(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ name: org.name, description: org.description }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  if (!res) throw new NinjaError("A NinjaOne não respondeu ao criar a organização.");
  if (res.status === 401 || res.status === 403) {
    tokens.delete(tokenKey(cfg, MANAGE));
    throw new NinjaError("A aplicação NinjaOne não tem permissão para criar organizações (libere o escopo Gerenciamento).", res.status);
  }
  if (!res.ok) throw new NinjaError(`A NinjaOne recusou a criação da organização (HTTP ${res.status}).`, res.status);
  const j = (await res.json().catch(() => null)) as { id?: unknown } | null;
  // Sem id na resposta: quem chama procura a organização pela marca.
  return typeof j?.id === "number" && Number.isInteger(j.id) && j.id > 0 ? j.id : null;
}

/**
 * Troca a política de um aparelho. Sem resposta clara (rede, 5xx), lê o aparelho para saber se a troca valeu:
 * só devolve sucesso quando a NinjaOne aceitou ou já mostra a política pedida.
 */
export async function ninjaSetDevicePolicy(cfg: NinjaConfig, deviceId: number, policyId: number, f: typeof fetch = fetch): Promise<void> {
  if (![deviceId, policyId].every((n) => Number.isInteger(n) && n > 0)) throw new NinjaError("Aparelho ou política inválida.");
  const token = await ninjaToken(cfg, f, MANAGE);
  const res = await f(new URL(`/v2/device/${deviceId}`, cfg.baseUrl), {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ policyId }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  if (res?.ok) return;
  if (res?.status === 401 || res?.status === 403) {
    tokens.delete(tokenKey(cfg, MANAGE));
    throw new NinjaError(NO_MANAGE, res.status);
  }
  if (res && res.status < 500) throw new NinjaError(`A NinjaOne recusou a troca de política (HTTP ${res.status}).`, res.status);
  const now = await ninjaGet<{ policyId?: unknown }>(cfg, `/v2/device/${deviceId}`, {}, f).catch(() => null);
  if (now?.policyId === policyId) return;
  throw new NinjaError("A NinjaOne não confirmou a troca. Confira a política do aparelho na NinjaOne antes de tentar de novo.", res?.status ?? null);
}
