// Cliente da API REST do Mercado Phone — SOMENTE SERVIDOR.
// A chave vem de MERCADO_PHONE_API_KEY e vai só no cabeçalho X-API-Key. Ela nunca é devolvida,
// registrada em log nem incluída em mensagens de erro. Nesta etapa a integração é somente leitura:
// qualquer método diferente de GET é recusado antes de sair do servidor.

export const MP_BASE = "https://platform.mercadophone.tech";

export type MpResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; error: string; retryAfter?: number };

// A API limita consultas por chave (~20 por minuto) e responde 429 com Retry-After. Depois de um 429,
// nenhuma chamada sai deste servidor até o prazo informado (a chave é uma só para todos os usuários).
let blockedUntil = 0;
let fetches = 0; // chamadas que de fato saíram para a API
export function _resetMpCooldown() { blockedUntil = 0; }

/** Segundos de espera: cabeçalho Retry-After ou o "aguarde Ns" do detail; mínimo 1 s. */
export function retryAfterSeconds(header: string | null, detail: string): number {
  const h = Number(header);
  if (Number.isFinite(h) && h > 0) return Math.ceil(h);
  const m = /aguarde\s+(\d+)\s*s|wait\s+(\d+)\s*s/i.exec(detail);
  return m ? Number(m[1] ?? m[2]) : 30;
}

const STATUS_MSG: Record<number, string> = {
  401: "Chave do Mercado Phone ausente ou revogada.",
  403: "A chave do Mercado Phone não tem acesso a este recurso ou loja.",
  404: "Registro não encontrado no Mercado Phone.",
  422: "Consulta inválida para o Mercado Phone.",
  429: "Limite de consultas do Mercado Phone atingido. Tente de novo em instantes.",
  502: "O sistema da loja no Mercado Phone está indisponível. Tente de novo em instantes.",
};

function apiKey(): string {
  const k = process.env["MERCADO_PHONE_API_KEY"];
  if (!k) throw new Error("Integração com o Mercado Phone não configurada (MERCADO_PHONE_API_KEY ausente no servidor).");
  return k;
}

/** Remove qualquer ocorrência da chave de um texto vindo de fora (defesa extra para logs/erros). */
export function redact(text: string): string {
  const k = process.env["MERCADO_PHONE_API_KEY"];
  let out = text.replace(/mpk_[A-Za-z0-9_-]+/g, "mpk_***");
  if (k) out = out.split(k).join("***");
  return out;
}

/** GET na API do Mercado Phone. `unitId` escolhe a loja (X-Unit-Id) quando a chave cobre mais de uma. */
export async function mpGet<T>(path: string, query: Record<string, string | number | boolean | undefined> = {}, opts: { unitId?: string | undefined; method?: string } = {}): Promise<MpResult<T>> {
  if ((opts.method ?? "GET").toUpperCase() !== "GET") throw new Error("Integração com o Mercado Phone é somente leitura.");
  if (!path.startsWith("/api/v1/")) throw new Error("Caminho inválido para a API do Mercado Phone.");
  const url = new URL(path, MP_BASE);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  const headers: Record<string, string> = { "X-API-Key": apiKey(), Accept: "application/json" };
  if (opts.unitId) headers["X-Unit-Id"] = opts.unitId;
  const wait = Math.ceil((blockedUntil - Date.now()) / 1000);
  if (wait > 0) return { ok: false, status: 429, error: `${STATUS_MSG[429]} Aguarde ${wait}s.`, retryAfter: wait };
  let res: Response;
  try {
    fetches++;
    res = await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(15000) });
  } catch {
    return { ok: false, status: 0, error: "Não foi possível falar com o Mercado Phone (rede ou tempo esgotado)." };
  }
  const body = await res.json().catch(() => null) as Record<string, unknown> | null;
  if (res.ok) return { ok: true, status: res.status, data: body as T };
  const detail = typeof body?.["detail"] === "string" ? redact(body["detail"]).slice(0, 200) : "";
  const error = [STATUS_MSG[res.status] ?? `Erro ${res.status} no Mercado Phone.`, detail].filter(Boolean).join(" ");
  if (res.status === 429) {
    const retryAfter = retryAfterSeconds(res.headers.get("retry-after"), detail);
    blockedUntil = Date.now() + retryAfter * 1000;
    return { ok: false, status: 429, error, retryAfter };
  }
  return { ok: false, status: res.status, error };
}

export type MpStore = { system_unit_id: number; name: string };
export type MpInventoryItem = {
  id: number | null; codigoProduto: string | null; sku: string | null; nome: string | null; descricao: string | null;
  aparelhoDescricao: string | null; tipoProdutoDescricao: string | null; imei: string | null; imei2: string | null;
  serialNumber: string | null; quantidade: number | null;
  /** Preço de venda em reais (campo oficial `valorVenda`). null quando a API não informa (vazio ou 0). */
  precoVenda: number | null;
  /** Preço a prazo (`valorPrazo`), quando informado. */
  precoPrazo: number | null;
  saudeBateria: number | string | null; disponibilidade: string | number | boolean | null; dataEntrada: string | null; dataUltimaVenda: string | null;
};
/** Item com custo: só existe no servidor e só sai para quem tem a permissão de ver custos. */
export type MpInventoryItemWithCost = MpInventoryItem & { custo: number | null };

const TEXT_FIELDS = [
  "id", "codigoProduto", "sku", "nome", "descricao", "aparelhoDescricao", "tipoProdutoDescricao", "imei", "imei2",
  "serialNumber", "quantidade", "saudeBateria", "disponibilidade", "dataEntrada", "dataUltimaVenda",
] as const;

/** Valor em reais vindo da API (número ou texto "1.234,56"/"1234.56"). 0, vazio ou inválido = não informado. */
export function moneyOrNull(v: unknown): number | null {
  if (v == null || v === "") return null;
  let n: number;
  if (typeof v === "number") n = v;
  else if (typeof v === "string") {
    const t = v.trim().replace(/[^\d,.-]/g, "");
    n = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
  } else return null;
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/**
 * Mapeia o item da API. Fornecedor, cliente e dados fiscais nunca saem do servidor; o custo (`valorCusto`)
 * fica num campo separado (`custo`) e é removido antes da resposta para quem não pode ver custos.
 */
export function mapInventoryItem(raw: Record<string, unknown>): MpInventoryItemWithCost {
  const out: Record<string, unknown> = {};
  for (const f of TEXT_FIELDS) {
    const v = raw[f];
    out[f] = v === undefined || v === null ? null : typeof v === "object" ? JSON.stringify(v) : v;
  }
  out["precoVenda"] = moneyOrNull(raw["valorVenda"]);
  out["precoPrazo"] = moneyOrNull(raw["valorPrazo"]);
  out["custo"] = moneyOrNull(raw["valorCusto"]);
  return out as MpInventoryItemWithCost;
}

export function withoutCost({ custo: _c, ...rest }: MpInventoryItemWithCost): MpInventoryItem {
  return rest;
}

/** Versão sem custo (uso geral). */
export function safeInventoryItem(raw: Record<string, unknown>): MpInventoryItem {
  return withoutCost(mapInventoryItem(raw));
}

type Page = { total: number; page: number; limit: number; items: Record<string, unknown>[] };
export type InventoryAll = {
  items: MpInventoryItemWithCost[]; total: number; complete: boolean; requests: number; fetchedAt: string;
  cached: boolean; error: string | null; retryAfter: number | null;
};
const cache = new Map<string, { at: number; value: InventoryAll }>();
const CACHE_MS = 60_000;
export function _clearMpCache() { cache.clear(); }

/**
 * Lê TODAS as páginas do estoque (300 por página, até `maxPages`). Guarda o resultado por 60 s,
 * para que abrir a tela várias vezes, ou vários usuários juntos, não gastem o limite da chave.
 * Se vier 429 no meio, devolve o que já leu com `complete: false` e o tempo de espera.
 */
export async function inventoryAll(opts: { unitId?: string | undefined; zeroed?: boolean; fresh?: boolean; maxPages?: number } = {}): Promise<InventoryAll> {
  const key = `${opts.unitId ?? ""}|${opts.zeroed ? "zerados" : "estoque"}`;
  const hit = cache.get(key);
  if (hit && !opts.fresh && Date.now() - hit.at < CACHE_MS) return { ...hit.value, cached: true, requests: 0 };
  const items: MpInventoryItemWithCost[] = [];
  let total = 0;
  const before = fetches;
  for (let page = 1; page <= (opts.maxPages ?? 20); page++) {
    const r = await mpGet<Page>("/api/v1/inventory", { page, limit: 300, ...(opts.zeroed ? { zero_or_negative_stock: true } : {}) }, { unitId: opts.unitId });
    if (!r.ok) {
      const requests = fetches - before;
      // Com 429, mostra a última leitura completa (se houver) em vez de nada.
      if (r.status === 429 && hit) return { ...hit.value, cached: true, requests, error: r.error, retryAfter: r.retryAfter ?? null };
      return { items, total, complete: false, requests, fetchedAt: new Date().toISOString(), cached: false, error: r.error, retryAfter: r.status === 429 ? r.retryAfter ?? null : null };
    }
    total = r.data.total;
    items.push(...(r.data.items ?? []).map(mapInventoryItem));
    if (items.length >= total || !r.data.items?.length) break;
  }
  const value: InventoryAll = { items, total, complete: items.length >= total, requests: fetches - before, fetchedAt: new Date().toISOString(), cached: false, error: null, retryAfter: null };
  cache.set(key, { at: Date.now(), value });
  return value;
}

// ---------------------------------------------------------------------------------------------
// Envio de vendas (escrita). Só acontece com MERCADO_PHONE_SALES_ENABLED=true no servidor; até lá,
// a venda é montada e conferida, mas nada é enviado ao Mercado Phone.
export function salesEnabled(): boolean {
  return process.env["MERCADO_PHONE_SALES_ENABLED"] === "true";
}

export type PostSaleResult =
  | { kind: "created"; remoteId: number }
  | { kind: "uncertain"; error: string }      // tempo esgotado, rede ou 5xx: pode ter sido gravada
  | { kind: "rejected"; status: number; error: string } // 4xx: não gravada
  | { kind: "rate_limited"; error: string; retryAfter: number };

export async function mpPostSale(payload: unknown, opts: { unitId?: string | undefined; timeoutMs?: number } = {}): Promise<PostSaleResult> {
  if (!salesEnabled()) throw new Error("Envio de vendas ao Mercado Phone desativado (MERCADO_PHONE_SALES_ENABLED).");
  const wait = Math.ceil((blockedUntil - Date.now()) / 1000);
  if (wait > 0) return { kind: "rate_limited", error: `${STATUS_MSG[429]} Aguarde ${wait}s.`, retryAfter: wait };
  const headers: Record<string, string> = { "X-API-Key": apiKey(), Accept: "application/json", "Content-Type": "application/json" };
  if (opts.unitId) headers["X-Unit-Id"] = opts.unitId;
  let res: Response;
  try {
    fetches++;
    res = await fetch(new URL("/api/v1/sales", MP_BASE), { method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(opts.timeoutMs ?? 20000) });
  } catch {
    return { kind: "uncertain", error: "Sem resposta do Mercado Phone (tempo esgotado ou rede). A venda pode ter sido registrada; será conferida antes de reenviar." };
  }
  const body = await res.json().catch(() => null) as Record<string, unknown> | null;
  const detail = typeof body?.["detail"] === "string" ? redact(body["detail"]).slice(0, 300) : body?.["detail"] ? redact(JSON.stringify(body["detail"])).slice(0, 300) : "";
  if (res.ok) {
    const id = Number(body?.["id"]);
    return Number.isFinite(id) && id > 0 ? { kind: "created", remoteId: id } : { kind: "uncertain", error: "O Mercado Phone respondeu sem o id da venda; será conferida antes de reenviar." };
  }
  if (res.status === 429) {
    const retryAfter = retryAfterSeconds(res.headers.get("retry-after"), detail);
    blockedUntil = Date.now() + retryAfter * 1000;
    return { kind: "rate_limited", error: [STATUS_MSG[429], detail].filter(Boolean).join(" "), retryAfter };
  }
  if (res.status >= 500) return { kind: "uncertain", error: [STATUS_MSG[res.status] ?? `Erro ${res.status} no Mercado Phone.`, detail].filter(Boolean).join(" ") };
  const msg = res.status === 403 ? "A chave do Mercado Phone não permite registrar vendas (pode ser somente leitura) ou não tem acesso a esta loja." : STATUS_MSG[res.status] ?? `Erro ${res.status} no Mercado Phone.`;
  return { kind: "rejected", status: res.status, error: [msg, detail].filter(Boolean).join(" ") };
}

/** Vendas remotas de um dia (para conferir, pela marca, se a venda já foi registrada). */
export async function mpSalesOfDay(day: string, opts: { unitId?: string | undefined } = {}): Promise<{ ok: true; items: { id: number | null; observacao?: string | null }[] } | { ok: false; error: string }> {
  const items: { id: number | null; observacao?: string | null }[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await mpGet<{ total: number; items: { id: number | null; observacao?: string | null }[] }>("/api/v1/sales", { page, limit: 300, dataVendaInicial: day, dataVendaFinal: day, order: "id", direction: "desc" }, opts);
    if (!r.ok) return { ok: false, error: r.error };
    items.push(...(r.data.items ?? []).map((x) => ({ id: x.id, observacao: x.observacao ?? null })));
    if (items.length >= r.data.total || !r.data.items?.length) break;
  }
  return { ok: true, items };
}

let methodsCache: { at: number; key: string; items: { id: number; name: string }[] } | null = null;
export async function mpPaymentMethods(opts: { unitId?: string | undefined } = {}): Promise<{ ok: true; items: { id: number; name: string }[] } | { ok: false; error: string }> {
  const key = opts.unitId ?? "";
  if (methodsCache && methodsCache.key === key && Date.now() - methodsCache.at < 10 * 60_000) return { ok: true, items: methodsCache.items };
  const r = await mpGet<{ items: { id: number; name: string }[] }>("/api/v1/finance/payment-methods", { limit: 300 }, opts);
  if (!r.ok) return { ok: false, error: r.error };
  methodsCache = { at: Date.now(), key, items: (r.data.items ?? []).map((m) => ({ id: m.id, name: m.name })) };
  return { ok: true, items: methodsCache.items };
}

/** Cliente do Mercado Phone com o mesmo CPF/CNPJ (ou, sem documento, o mesmo telefone). Nunca cria cliente. */
export async function mpFindCustomer(client: { document: string | null; whatsapp: string | null }, opts: { unitId?: string | undefined } = {}): Promise<number | null> {
  const doc = (client.document ?? "").replace(/\D/g, "");
  const phone = (client.whatsapp ?? "").replace(/\D/g, "");
  const query = doc.length >= 11 ? { cpfCnpj: doc } : phone.length >= 10 ? { telefone: phone } : null;
  if (!query) return null;
  const r = await mpGet<{ items: { id: number | null }[] }>("/api/v1/customers", { ...query, limit: 2 }, opts);
  // Só vincula quando há exatamente um cliente correspondente.
  return r.ok && r.data.items?.length === 1 ? r.data.items[0]!.id ?? null : null;
}

/** Vendas do Mercado Phone num intervalo (com itens e pagamentos), todas as páginas. Somente leitura. */
export async function mpSalesRange(from: string, to: string, opts: { unitId?: string | undefined; maxPages?: number } = {}):
  Promise<{ ok: true; items: Record<string, unknown>[]; complete: boolean } | { ok: false; error: string; retryAfter?: number }> {
  const items: Record<string, unknown>[] = [];
  let complete = false;
  for (let page = 1; page <= (opts.maxPages ?? 20); page++) {
    const r = await mpGet<{ total: number; items: Record<string, unknown>[] }>("/api/v1/sales",
      { include_payments: true, dataVendaInicial: from, dataVendaFinal: to, page, limit: 300, order: "id", direction: "asc" }, { unitId: opts.unitId });
    if (!r.ok) return { ok: false, error: r.error, ...(r.retryAfter ? { retryAfter: r.retryAfter } : {}) };
    items.push(...(r.data.items ?? []));
    complete = items.length >= r.data.total;
    if (complete || !r.data.items?.length) break;
  }
  return { ok: true, items, complete };
}
