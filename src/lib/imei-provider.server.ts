// Consulta de aparelho por IMEI no IMEIcheck.net — SOMENTE SERVIDOR. Cada consulta nova é paga pela conta da plataforma.
// Documentação: https://app.theneo.io/webanite/imeicheck-net/api-reference (POST /v1/checks, GET /v1/checks/{id}).
// A chave vem de IMEICHECK_API_KEY e nunca é devolvida nem registrada em log.
const BASE = "https://api.imeicheck.net/v1/checks";

export type ProviderCheck =
  | { kind: "ok"; checkId: string; properties: Record<string, unknown> }
  | { kind: "sem_dados"; checkId: string | null }
  | { kind: "pendente"; checkId: string }
  | { kind: "erro"; checkId: string | null; status: number };

export const imeiProviderReady = () => Boolean(process.env["IMEICHECK_API_KEY"]);

/** Cria a consulta (ou retoma `checkId`, sem cobrar de novo) e espera até `budgetMs` pelo resultado. */
export async function checkImei(imei: string, checkId: string | null, budgetMs = 8000, waitMs = 1500): Promise<ProviderCheck> {
  const key = process.env["IMEICHECK_API_KEY"];
  if (!key) throw new Error("IMEICHECK_API_KEY ausente no servidor.");
  const serviceId = Number(process.env["IMEICHECK_SERVICE_ID"] || 1);
  const end = Date.now() + budgetMs;
  const headers = { Authorization: `Bearer ${key}`, Accept: "application/json", "Accept-Language": "en", "Content-Type": "application/json" };
  let id = checkId;
  for (;;) {
    let res: Response;
    try {
      const signal = AbortSignal.timeout(Math.max(500, end - Date.now()));
      res = id
        ? await fetch(`${BASE}/${encodeURIComponent(id)}`, { headers, signal })
        : await fetch(BASE, { method: "POST", headers, body: JSON.stringify({ deviceId: imei, serviceId }), signal });
    } catch {
      return id ? { kind: "pendente", checkId: id } : { kind: "erro", checkId: null, status: 0 };
    }
    if (!res.ok) {
      console.error("[imei-provider] HTTP", res.status);
      return { kind: "erro", checkId: res.status === 404 ? null : id, status: res.status };
    }
    const body = (await res.json().catch(() => null)) as { id?: unknown; status?: unknown; properties?: unknown } | null;
    if (typeof body?.id === "string") id = body.id;
    if (body?.status === "successful") return { kind: "ok", checkId: id ?? "", properties: body.properties && typeof body.properties === "object" && !Array.isArray(body.properties) ? (body.properties as Record<string, unknown>) : {} };
    if (body?.status === "unsuccessful") return { kind: "sem_dados", checkId: id };
    if (!id || (body?.status !== "waiting" && body?.status !== "processing")) return { kind: "erro", checkId: null, status: res.status };
    if (Date.now() + waitMs >= end) return { kind: "pendente", checkId: id };
    await new Promise((r) => setTimeout(r, waitMs));
  }
}
