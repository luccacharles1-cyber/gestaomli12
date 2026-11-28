import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * A chave do Mercado Phone cobre uma loja específica. Até existir uma tabela de conexões por loja,
 * o vínculo vem do servidor: MERCADO_PHONE_STORE_ID (id da loja no Gestão MLI) e, se a chave cobrir
 * várias lojas, MERCADO_PHONE_UNIT_ID (system_unit_id no Mercado Phone). Outra loja nunca recebe esse estoque.
 */
function linkedStore(storeId: string) {
  const linked = process.env["MERCADO_PHONE_STORE_ID"];
  if (!linked || linked !== storeId) throw new Error("Mercado Phone não está conectado a esta loja.");
  return { unitId: process.env["MERCADO_PHONE_UNIT_ID"] || undefined };
}

async function requireMember(db: any, storeId: string) {
  const r = await db.rpc("is_store_member", { _store_id: storeId });
  if (r.error || !r.data) throw new Error("Sem acesso a esta loja.");
}

/** Consulta de estoque no Mercado Phone, somente leitura. Nunca devolve custo nem a chave. */
export const mercadoPhoneInventory = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({
    storeId: z.string().uuid(),
    page: z.number().int().min(1).max(10000).default(1),
    limit: z.number().int().min(1).max(300).default(50),
    imei: z.string().regex(/^\d{4,20}$/).optional(),
  }))
  .handler(async ({ data, context }) => {
    await requireMember(context.supabase, data.storeId);
    const { unitId } = linkedStore(data.storeId);
    const { mpGet, safeInventoryItem } = await import("./mercado-phone.server");
    const r = await mpGet<{ total: number; page: number; limit: number; items: Record<string, unknown>[] }>(
      "/api/v1/inventory", { page: data.page, limit: data.limit, imei: data.imei }, { unitId });
    if (!r.ok) throw new Error(r.error);
    return { total: r.data.total, page: r.data.page, limit: r.data.limit, items: (r.data.items ?? []).map(safeInventoryItem) };
  });

/** Lojas que a chave alcança (dono confere o vínculo). */
export const mercadoPhoneStores = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const owner = await context.supabase.rpc("is_store_owner", { _store_id: data.storeId });
    if (owner.error || !owner.data) throw new Error("Somente o proprietário consulta a integração.");
    linkedStore(data.storeId);
    const { mpGet } = await import("./mercado-phone.server");
    const r = await mpGet<{ cross_unit: boolean; stores: { system_unit_id: number; name: string }[] }>("/api/v1/stores");
    if (!r.ok) throw new Error(r.error);
    return r.data;
  });

/** Se a loja tem o Mercado Phone conectado (sem expor nada da chave). */
export const mercadoPhoneStatus = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    await requireMember(context.supabase, data.storeId);
    return { connected: Boolean(process.env["MERCADO_PHONE_API_KEY"]) && process.env["MERCADO_PHONE_STORE_ID"] === data.storeId };
  });

/** Estoque completo (todas as páginas) do Mercado Phone, somente leitura, com cache de 60 s no servidor. */
export const mercadoPhoneInventoryAll = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), zeroed: z.boolean().default(false), fresh: z.boolean().default(false) }))
  .handler(async ({ data, context }) => {
    await requireMember(context.supabase, data.storeId);
    const { unitId } = linkedStore(data.storeId);
    const { inventoryAll, withoutCost } = await import("./mercado-phone.server");
    // Custo só para quem já tem a permissão de ver custos no Gestão MLI (mesma regra de device_costs).
    const perm = await context.supabase.rpc("has_store_permission", { _store_id: data.storeId, _perm: "view_costs" });
    const canSeeCost = !perm.error && perm.data === true;
    const r = await inventoryAll({ unitId, zeroed: data.zeroed, fresh: data.fresh });
    return { ...r, costIncluded: canSeeCost, items: r.items.map((i) => (canSeeCost ? i : { ...withoutCost(i), custo: null })) };
  });
