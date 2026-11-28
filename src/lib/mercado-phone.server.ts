// Cliente da API REST do Mercado Phone — SOMENTE SERVIDOR.
// A chave vem de MERCADO_PHONE_API_KEY e vai só no cabeçalho X-API-Key. Ela nunca é devolvida,
// registrada em log nem incluída em mensagens de erro. Nesta etapa a integração é somente leitura:
// qualquer método diferente de GET é recusado antes de sair do servidor.

export const MP_BASE = "https://platform.mercadophone.tech";

export type MpResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; error: string };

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
  let res: Response;
  try {
    res = await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(15000) });
  } catch {
    return { ok: false, status: 0, error: "Não foi possível falar com o Mercado Phone (rede ou tempo esgotado)." };
  }
  const body = await res.json().catch(() => null) as Record<string, unknown> | null;
  if (res.ok) return { ok: true, status: res.status, data: body as T };
  const detail = typeof body?.["detail"] === "string" ? redact(body["detail"]).slice(0, 200) : "";
  return { ok: false, status: res.status, error: [STATUS_MSG[res.status] ?? `Erro ${res.status} no Mercado Phone.`, detail].filter(Boolean).join(" ") };
}

export type MpStore = { system_unit_id: number; name: string };
export type MpInventoryItem = {
  id: number | null; codigoProduto: string | null; sku: string | null; nome: string | null; descricao: string | null;
  aparelhoDescricao: string | null; tipoProdutoDescricao: string | null; imei: string | null; imei2: string | null;
  serialNumber: string | null; quantidade: number | null; valorVenda: number | null; valorPrazo: number | null;
  saudeBateria: number | string | null; disponibilidade: string | number | boolean | null; dataEntrada: string | null; dataUltimaVenda: string | null;
};

const SAFE_FIELDS: (keyof MpInventoryItem)[] = [
  "id", "codigoProduto", "sku", "nome", "descricao", "aparelhoDescricao", "tipoProdutoDescricao", "imei", "imei2",
  "serialNumber", "quantidade", "valorVenda", "valorPrazo", "saudeBateria", "disponibilidade", "dataEntrada", "dataUltimaVenda",
];

/**
 * Só campos de estoque/venda. Custos (valorCusto), fornecedor, cliente e dados fiscais ficam no servidor:
 * no Gestão MLI o custo só chega a quem tem permissão (device_costs), e aqui ainda não há esse controle.
 */
export function safeInventoryItem(raw: Record<string, unknown>): MpInventoryItem {
  const out: Record<string, unknown> = {};
  for (const f of SAFE_FIELDS) {
    const v = raw[f];
    out[f] = v === undefined || (typeof v === "object" && v !== null) ? (v == null ? null : JSON.stringify(v)) : v;
  }
  return out as MpInventoryItem;
}
