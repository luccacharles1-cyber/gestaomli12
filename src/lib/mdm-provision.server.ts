// MDM — ativação depois do pagamento confirmado (SOMENTE SERVIDOR, 0087).
// Cria ou reaproveita a organização EXCLUSIVA da loja na NinjaOne e ativa o pacote. Nunca usa a organização da cortesia (DELUCCA)
// nem a de outra loja: o banco devolve a lista proibida na reserva (mdm_org_claim) e confere de novo ao gravar (mdm_org_done).
// A organização é reconhecida pela marca na descrição (nunca pelo nome), então repetir depois de uma falha não cria outra.
// Nada aqui cobra, nem envia comando a aparelhos. Erros ficam registrados para a equipe (mdm_provisioning) e podem ser repetidos.
import { NinjaError, ninjaConfig, ninjaCreateOrganization, ninjaOrganizations, type NinjaConfig, type NinjaEnv } from "./ninjaone.server";

type Db = { rpc: (fn: string, a?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> };
async function admin(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as unknown as Db;
}

/** Marca gravada na descrição da organização: liga a organização a uma única loja. */
export const orgMarker = (storeId: string) => `[gestao-mli:loja:${storeId}]`;
/** Nome visível na NinjaOne. */
export const orgName = (storeName: string) => `${storeName.replace(/\s+/g, " ").trim().slice(0, 80) || "Loja"} · Gestão MLI`;

/** Organização modelo opcional (copia configurações). Recusa a da cortesia ou de outra loja: modelo não pode ser a DELUCCA. */
export function templateOrg(env: NinjaEnv, protectedIds: number[]): number | null {
  const raw = env["NINJAONE_TEMPLATE_ORG_ID"]?.trim();
  if (!raw) return null;
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new NinjaError("NINJAONE_TEMPLATE_ORG_ID inválido.");
  if (protectedIds.includes(id)) throw new NinjaError("NINJAONE_TEMPLATE_ORG_ID aponta para a organização da cortesia ou de outra loja. Use uma organização modelo sem aparelhos.");
  return id;
}

/** Procura a organização desta loja pela marca. Mais de uma, ou uma proibida, é recusada: na dúvida, nada é vinculado. */
export async function findOwnOrg(cfg: NinjaConfig, storeId: string, protectedIds: number[], f?: typeof fetch): Promise<number | null> {
  const mark = orgMarker(storeId);
  const hits = (await ninjaOrganizations(cfg, f)).filter((o) => o.description?.includes(mark));
  if (hits.length > 1) throw new NinjaError("Há mais de uma organização com a marca desta loja na NinjaOne. Deixe só uma.");
  const hit = hits[0];
  if (!hit) return null;
  if (protectedIds.includes(hit.id)) throw new NinjaError(`A organização ${hit.id} tem a marca desta loja, mas pertence à cortesia ou a outra loja.`);
  return hit.id;
}

export type ProvisionResult = "ativa" | "pendente" | "em_andamento" | "manual" | "nada" | "falha";
type Claim = { action: "nada" | "ativar" | "manual" | "ocupado" | "criar"; store_id?: string; store_name?: string; protected?: number[] };

/**
 * Tenta ativar o pacote pago. Seguro para repetir e para rodar em paralelo (webhook, "Já paguei", tarefa agendada):
 * a reserva no banco deixa uma execução por vez e a organização já criada é reaproveitada.
 * `minGapSeconds` limita a frequência de quem pede de novo pela tela.
 */
export async function provisionSubscription(subscriptionId: string, opts: { env?: NinjaEnv; fetch?: typeof fetch; minGapSeconds?: number } = {}): Promise<ProvisionResult> {
  const db = await admin();
  const env = opts.env ?? process.env;
  const c = await db.rpc("mdm_org_claim", { _subscription_id: subscriptionId, _min_gap_seconds: opts.minGapSeconds ?? 0 });
  if (c.error) throw new Error(c.error.message);
  const claim = c.data as Claim;
  if (claim.action === "nada") return "nada";
  if (claim.action === "manual") return "manual";
  if (claim.action === "ocupado") return "em_andamento";
  if (claim.action === "ativar") {
    const r = await db.rpc("mdm_provision", { _subscription_id: subscriptionId });
    if (r.error) throw new Error(r.error.message);
    return r.data === "ativa" ? "ativa" : "pendente";
  }
  const storeId = claim.store_id!;
  const protectedIds = (claim.protected ?? []).map(Number);
  try {
    const cfg = ninjaConfig(env);
    if (!cfg) throw new NinjaError("Integração NinjaOne não configurada no servidor (NINJAONE_BASE_URL, NINJAONE_CLIENT_ID, NINJAONE_CLIENT_SECRET).");
    let id = await findOwnOrg(cfg, storeId, protectedIds, opts.fetch);
    if (!id) {
      const created = await ninjaCreateOrganization(cfg, { name: orgName(claim.store_name ?? ""), description: `Organização exclusiva da loja no Gestão MLI. Não altere esta marca: ${orgMarker(storeId)}` }, templateOrg(env, protectedIds), opts.fetch);
      id = created ?? (await findOwnOrg(cfg, storeId, protectedIds, opts.fetch));
      if (!id) throw new NinjaError("A NinjaOne não devolveu a organização criada. A próxima tentativa procura antes de criar.");
    }
    if (protectedIds.includes(id)) throw new NinjaError(`A NinjaOne devolveu a organização ${id}, que pertence à cortesia ou a outra loja.`);
    const done = await db.rpc("mdm_org_done", { _subscription_id: subscriptionId, _organization_id: id });
    if (done.error) throw new Error(done.error.message);
    return done.data === "ativa" ? "ativa" : "pendente";
  } catch (e) {
    // Só o motivo técnico, sem dados pessoais nem segredos (as mensagens acima não carregam nenhum dos dois).
    const msg = e instanceof Error ? e.message : String(e);
    await db.rpc("mdm_org_fail", { _subscription_id: subscriptionId, _detail: msg });
    console.error("mdm provisionamento", msg);
    return "falha";
  }
}

/** Pacotes pagos que ainda esperam ativação (tarefa agendada). Cada um em separado: a falha de um não para os outros. */
export async function provisionPending(limit = 10, opts: { env?: NinjaEnv; fetch?: typeof fetch } = {}): Promise<{ activated: number; failed: number }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const r = await (supabaseAdmin as any).from("mdm_subscriptions").select("id").eq("status", "aguardando_ativacao").eq("payment_status", "pago") // eslint-disable-line @typescript-eslint/no-explicit-any
    .not("term_months", "is", null).order("updated_at").limit(limit);
  if (r.error) throw new Error(r.error.message);
  const out = { activated: 0, failed: 0 };
  for (const s of (r.data ?? []) as Array<{ id: string }>) {
    try {
      const x = await provisionSubscription(s.id, opts);
      if (x === "ativa") out.activated++;
      else if (x === "falha") out.failed++;
    } catch { out.failed++; }
  }
  return out;
}
