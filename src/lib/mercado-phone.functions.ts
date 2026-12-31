import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { dbError } from "@/lib/public-error";

/**
 * A chave do Mercado Phone cobre uma loja específica. Até existir uma tabela de conexões por loja,
 * o vínculo vem do servidor: MERCADO_PHONE_STORE_ID (id da loja no Gestão MLI) e, se a chave cobrir
 * várias lojas, MERCADO_PHONE_UNIT_ID (system_unit_id no Mercado Phone). Outra loja nunca recebe esse estoque.
 */
export function linkedStore(storeId: string) {
  const linked = process.env["MERCADO_PHONE_STORE_ID"];
  if (!linked || linked !== storeId) throw new Error("Mercado Phone não está conectado a esta loja.");
  return { unitId: process.env["MERCADO_PHONE_UNIT_ID"] || undefined };
}

/** Depois da virada do estoque, o dono pode desligar a consulta de estoque ao Mercado Phone desta loja. */
export async function stockQueryEnabled(db: any, storeId: string): Promise<boolean> {
  const r = await db.from("stock_migration_settings").select("stock_query_enabled").eq("store_id", storeId).maybeSingle();
  return r.data?.stock_query_enabled ?? true;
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
    const connected = Boolean(process.env["MERCADO_PHONE_API_KEY"]) && process.env["MERCADO_PHONE_STORE_ID"] === data.storeId;
    const st = await (context.supabase as any).from("stock_migration_settings").select("stock_query_enabled, migrated_batch_id").eq("store_id", data.storeId).maybeSingle();
    // `migrated`: a aba continua visível para o relatório da migração mesmo sem a integração ligada.
    return { connected, stockQueryEnabled: connected && (st.data?.stock_query_enabled ?? true), migrated: Boolean(st.data?.migrated_batch_id) };
  });

/** Estoque completo (todas as páginas) do Mercado Phone, somente leitura, com cache de 60 s no servidor. */
export const mercadoPhoneInventoryAll = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), zeroed: z.boolean().default(false), fresh: z.boolean().default(false) }))
  .handler(async ({ data, context }) => {
    await requireMember(context.supabase, data.storeId);
    const { unitId } = linkedStore(data.storeId);
    if (!(await stockQueryEnabled(context.supabase, data.storeId))) throw new Error("A consulta de estoque ao Mercado Phone foi desligada nesta loja depois da migração.");
    const { inventoryAll, withoutCost } = await import("./mercado-phone.server");
    // Custo só para quem já tem a permissão de ver custos no Gestão MLI (mesma regra de device_costs).
    const perm = await context.supabase.rpc("has_store_permission", { _store_id: data.storeId, _perm: "view_costs" });
    const canSeeCost = !perm.error && perm.data === true;
    const r = await inventoryAll({ unitId, zeroed: data.zeroed, fresh: data.fresh });
    return { ...r, costIncluded: canSeeCost, items: r.items.map((i) => (canSeeCost ? i : { ...withoutCost(i), custo: null })) };
  });

async function requirePerm(db: any, storeId: string, perm: string, msg: string) {
  const r = await db.rpc("has_store_permission", { _store_id: storeId, _perm: perm });
  if (r.error || !r.data) throw new Error(msg);
}

function paymentOverrides(): Record<string, number> {
  try {
    const raw = JSON.parse(process.env["MERCADO_PHONE_PAYMENT_MAP"] || "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => Number.isInteger(v)).map(([k, v]) => [k, v as number]));
  } catch { return {}; }
}

/** PDV: confere, antes de finalizar, se cada aparelho existe e tem saldo no Mercado Phone (pelo IMEI). Somente leitura. */
export const mercadoPhoneCheckDevices = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), deviceIds: z.array(z.string().uuid()).max(50) }))
  .handler(async ({ data, context }) => {
    await requireMember(context.supabase, data.storeId);
    // Depois da virada com a consulta desligada, o PDV usa só o estoque nativo.
    const connected = Boolean(process.env["MERCADO_PHONE_API_KEY"]) && process.env["MERCADO_PHONE_STORE_ID"] === data.storeId && (await stockQueryEnabled(context.supabase, data.storeId));
    const { salesEnabled, inventoryAll } = await import("./mercado-phone.server");
    if (!connected || !data.deviceIds.length) return { connected, salesEnabled: salesEnabled(), results: [], error: null as string | null };
    const { unitId } = linkedStore(data.storeId);
    const devs = await context.supabase.from("devices").select("id, model, storage, imei1, imei2").eq("store_id", data.storeId).in("id", data.deviceIds);
    if (devs.error) throw dbError("mercado-phone", devs.error);
    const stock = await inventoryAll({ unitId });
    if (!stock.complete) return { connected, salesEnabled: salesEnabled(), results: [], error: `Não foi possível conferir o estoque do Mercado Phone agora. ${stock.error ?? ""}`.trim() };
    const { checkDevices } = await import("./mercado-phone-sales");
    const results = checkDevices(stock.items, (devs.data ?? []).map((d) => ({ deviceId: d.id, imei1: d.imei1, imei2: d.imei2, label: [d.model, d.storage].filter(Boolean).join(" ") })));
    return { connected, salesEnabled: salesEnabled(), results, error: null as string | null };
  });

/**
 * Sincroniza uma venda concluída do Gestão MLI com o Mercado Phone (idempotente). Com o envio desativado
 * (padrão), só monta e confere a venda e registra "pendente — envio desativado".
 */
export const mercadoPhoneSyncSale = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), saleId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    await requirePerm(context.supabase, data.storeId, "register_sales", "Sem permissão para registrar vendas.");
    const { unitId } = linkedStore(data.storeId);
    const db = context.supabase;
    // Venda que veio do Mercado Phone nunca volta para lá.
    const imported = await db.from("mercado_phone_imports").select("remote_id").eq("sale_id", data.saleId).maybeSingle();
    if (imported.data) return { status: "sincronizada", remoteId: Number(imported.data.remote_id), lastError: "Venda importada do Mercado Phone.", simulated: false, attempts: 0 };
    const sale = await db.from("sales").select("id, store_id, status, receipt_number, created_at, total, discount, trade_in_value, client_id, clients(name, document, whatsapp)").eq("id", data.saleId).eq("store_id", data.storeId).maybeSingle();
    if (sale.error) throw dbError("mercado-phone", sale.error);
    if (!sale.data) throw new Error("Venda não encontrada nesta loja.");
    if (sale.data.status !== "concluida") throw new Error("Só vendas concluídas são enviadas ao Mercado Phone.");
    const [items, prods, pays] = await Promise.all([
      db.from("sale_items").select("device_id, price, devices(model, storage, imei1, imei2)").eq("sale_id", data.saleId),
      db.from("sale_product_items").select("accessory_id, name, quantity, unit_price, accessories(sku)").eq("sale_id", data.saleId),
      db.from("sale_payments").select("method, amount, installments").eq("sale_id", data.saleId),
    ]);
    for (const q of [items, prods, pays]) if (q.error) throw dbError("mercado-phone", q.error);

    const [{ supabaseAdmin }, mp, sales, sync] = await Promise.all([
      import("@/integrations/supabase/client.server"), import("./mercado-phone.server"), import("./mercado-phone-sales"), import("./mercado-phone-sync.server"),
    ]);
    const s = sale.data as any;
    const gestao: import("./mercado-phone-sales").GestaoSale = {
      id: s.id, receiptNumber: s.receipt_number, createdAt: s.created_at, total: Number(s.total), discount: Number(s.discount ?? 0), tradeInValue: Number(s.trade_in_value ?? 0),
      devices: (items.data ?? []).map((i: any) => ({ deviceId: i.device_id, imei1: i.devices?.imei1 ?? null, imei2: i.devices?.imei2 ?? null, price: Number(i.price), label: [i.devices?.model, i.devices?.storage].filter(Boolean).join(" ") || "Aparelho" })),
      products: (prods.data ?? []).map((p: any) => ({ accessoryId: p.accessory_id, sku: p.accessories?.sku ?? null, name: p.name, quantity: Number(p.quantity), unitPrice: Number(p.unit_price) })),
      payments: (pays.data ?? []).map((p: any) => ({ method: p.method, amount: Number(p.amount), installments: p.installments })),
      client: s.clients ? { name: s.clients.name, document: s.clients.document ?? null, whatsapp: s.clients.whatsapp ?? null } : null,
    };
    const day = sales.mpDate(gestao.createdAt).slice(0, 10);
    const row = await sync.syncSale(data.saleId, data.storeId, {
      repo: sync.supabaseRepo(supabaseAdmin),
      enabled: mp.salesEnabled(),
      build: async () => {
        const [stock, methods] = await Promise.all([mp.inventoryAll({ unitId }), mp.mpPaymentMethods({ unitId })]);
        if (!stock.complete) return { ok: false, problems: [`Estoque do Mercado Phone indisponível agora. ${stock.error ?? ""}`.trim()] };
        if (!methods.ok) return { ok: false, problems: [`Formas de pagamento do Mercado Phone indisponíveis. ${methods.error}`] };
        const clienteId = gestao.client ? await mp.mpFindCustomer(gestao.client, { unitId }) : null;
        return sales.buildSalePayload(gestao, { stock: stock.items, methods: methods.items, overrides: paymentOverrides(), clienteId });
      },
      post: (payload) => mp.mpPostSale(payload, { unitId }),
      remoteOfDay: () => mp.mpSalesOfDay(day, { unitId }),
    });
    return { status: row.status, remoteId: row.remote_id, lastError: row.last_error, simulated: row.simulated, attempts: row.attempts };
  });

// ------------------------------------------------------------------------------------------------
// Mercado Phone → Gestão MLI: importação das vendas feitas no PDV do Mercado Phone.

/** Dono ativa (ou muda) a data a partir da qual as vendas do Mercado Phone entram no Gestão. */
export const mercadoPhoneImportSetup = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), importFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }))
  .handler(async ({ data, context }) => {
    const owner = await context.supabase.rpc("is_store_owner", { _store_id: data.storeId });
    if (owner.error || !owner.data) throw new Error("Somente o proprietário ativa a importação.");
    linkedStore(data.storeId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const r = await (supabaseAdmin as any).from("mercado_phone_import_state").upsert({ store_id: data.storeId, import_from: data.importFrom, last_run_at: null, updated_at: new Date().toISOString() });
    if (r.error) throw dbError("mercado-phone", r.error);
    return { ok: true };
  });

/**
 * Importa as vendas novas do Mercado Phone (desde a data configurada até hoje). Idempotente: cada venda
 * remota vira no máximo uma venda no Gestão. No máximo uma execução a cada 2 minutos (ou 15 s com "agora").
 */
export const mercadoPhoneImportRun = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), force: z.boolean().default(false), retryRemoteId: z.number().int().optional() }))
  .handler(async ({ data, context }) => {
    await requirePerm(context.supabase, data.storeId, "register_sales", "Sem permissão para registrar vendas.");
    const { unitId } = linkedStore(data.storeId);
    const [{ supabaseAdmin }, { runMercadoPhoneImport }] = await Promise.all([import("@/integrations/supabase/client.server"), import("./mercado-phone-import-run.server")]);
    return runMercadoPhoneImport({
      admin: supabaseAdmin, storeId: data.storeId, actorId: context.userId, unitId,
      minInterval: data.force ? "15 seconds" : "2 minutes", force: data.force, retryRemoteId: data.retryRemoteId,
    });
  });
