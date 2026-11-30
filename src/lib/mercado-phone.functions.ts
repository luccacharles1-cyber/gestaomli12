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
    const connected = Boolean(process.env["MERCADO_PHONE_API_KEY"]) && process.env["MERCADO_PHONE_STORE_ID"] === data.storeId;
    const { salesEnabled, inventoryAll } = await import("./mercado-phone.server");
    if (!connected || !data.deviceIds.length) return { connected, salesEnabled: salesEnabled(), results: [], error: null as string | null };
    const { unitId } = linkedStore(data.storeId);
    const devs = await context.supabase.from("devices").select("id, model, storage, imei1, imei2").eq("store_id", data.storeId).in("id", data.deviceIds);
    if (devs.error) throw new Error(devs.error.message);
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
    if (sale.error) throw new Error(sale.error.message);
    if (!sale.data) throw new Error("Venda não encontrada nesta loja.");
    if (sale.data.status !== "concluida") throw new Error("Só vendas concluídas são enviadas ao Mercado Phone.");
    const [items, prods, pays] = await Promise.all([
      db.from("sale_items").select("device_id, price, devices(model, storage, imei1, imei2)").eq("sale_id", data.saleId),
      db.from("sale_product_items").select("accessory_id, name, quantity, unit_price, accessories(sku)").eq("sale_id", data.saleId),
      db.from("sale_payments").select("method, amount, installments").eq("sale_id", data.saleId),
    ]);
    for (const q of [items, prods, pays]) if (q.error) throw new Error(q.error.message);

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
    if (r.error) throw new Error(r.error.message);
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
    const [{ supabaseAdmin }, mp, imp] = await Promise.all([import("@/integrations/supabase/client.server"), import("./mercado-phone.server"), import("./mercado-phone-import")]);
    const admin = supabaseAdmin as any;
    const st = await admin.from("mercado_phone_import_state").select("import_from").eq("store_id", data.storeId).maybeSingle();
    if (!st.data) return { ran: false, reason: "not_configured" as const, summary: null };
    const claim = await admin.rpc("mercado_phone_import_claim", { _store_id: data.storeId, _min_interval: data.force ? "15 seconds" : "2 minutes" });
    if (claim.error) throw new Error(claim.error.message);
    if (!claim.data) return { ran: false, reason: "recent" as const, summary: null };

    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
    const summary = { found: 0, imported: 0, errors: 0, ignored: 0, skipped: 0, error: null as string | null };
    const finish = async () => { await admin.from("mercado_phone_import_state").update({ last_result: { ...summary, at: new Date().toISOString() } }).eq("store_id", data.storeId); return { ran: true, reason: null, summary }; };

    const remote = await mp.mpSalesRange(st.data.import_from, today, { unitId });
    if (!remote.ok) { summary.error = remote.error; return finish(); }
    const sales = remote.items as import("./mercado-phone-import").MpRemoteSale[];
    summary.found = sales.length;
    const ids = sales.map((s) => s.id).filter((x): x is number => typeof x === "number");
    const done = ids.length ? (await admin.from("mercado_phone_imports").select("remote_id,status,attempts").eq("store_id", data.storeId).in("remote_id", ids)).data ?? [] : [];
    const prev = new Map<number, { status: string; attempts: number }>(done.map((d: any) => [Number(d.remote_id), d]));
    const todo = sales.filter((s) => s.id && (!prev.has(s.id) || (prev.get(s.id)!.status === "erro" && (data.force || data.retryRemoteId === s.id || prev.get(s.id)!.attempts < 3))));
    summary.skipped = sales.length - todo.length;
    if (!todo.length) return finish();

    // Estoque do Mercado Phone (com e sem saldo) para saber IMEI, nome e custo de cada produtoId: 1 leitura em cache.
    const [pos, zero] = await Promise.all([mp.inventoryAll({ unitId }), mp.inventoryAll({ unitId, zeroed: true })]);
    if (!pos.complete || !zero.complete) { summary.error = `Estoque do Mercado Phone indisponível agora. ${pos.error ?? zero.error ?? ""}`.trim(); return finish(); }
    const inv = new Map<number, import("./mercado-phone-import").MpInvLite>();
    for (const i of [...pos.items, ...zero.items]) if (i.id) inv.set(i.id, i);

    const record = (s: { id: number | null; dataVenda?: string | null; totalVenda?: number | null; clienteNome?: string | null; cliente?: { nome?: string | null } | null }, status: "erro" | "ignorada", err: string) =>
      admin.from("mercado_phone_imports").upsert({
        store_id: data.storeId, remote_id: s.id, status, last_error: err.slice(0, 500), remote_date: imp.remoteDateToIso(s.dataVenda), remote_total: s.totalVenda ?? null,
        client_name: s.cliente?.nome ?? s.clienteNome ?? null, attempts: (prev.get(s.id!)?.attempts ?? 0) + 1, updated_at: new Date().toISOString(),
      });
    for (const s of todo) {
      const m = imp.mapRemoteSale(s, inv);
      if (m.kind === "ignore") { summary.ignored++; await record(s, "ignorada", m.reason); continue; }
      if (m.kind === "error") { summary.errors++; await record(s, "erro", m.reason); continue; }
      // Venda já trazida pelo histórico (XLS): não importa de novo para não contar duas vezes.
      const imeis = m.payload.items.filter((i) => i.kind === "device").flatMap((i) => [i.imei1, i.imei2]).filter((x): x is string => !!x);
      if (imeis.length) {
        const inHistory = await admin.from("historical_sale_items").select("imei").eq("store_id", data.storeId).in("imei", imeis).limit(1);
        if (inHistory.error) { summary.errors++; await record(s, "erro", "Não foi possível conferir o histórico importado."); continue; }
        if (inHistory.data?.length) { summary.ignored++; await record(s, "ignorada", "Venda já está no histórico importado do Mercado Phone (mesmo IMEI)."); continue; }
      }
      const res = await admin.rpc("import_mercado_phone_sale", { _store_id: data.storeId, _actor: context.userId, _remote: m.payload });
      if (res.error) { summary.errors++; await record(s, "erro", res.error.message); } else summary.imported++;
    }
    return finish();
  });
