import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Json } from "@/integrations/supabase/types";
import type { LocalAccessory, LocalDevice, Plan, SourceDiff, SourceItem } from "./stock-migration";
import { dbError } from "@/lib/public-error";

/**
 * Migração definitiva do estoque do Mercado Phone para Aparelhos e Acessórios (só o dono da loja ligada à
 * chave). A leitura do Mercado Phone é sempre nova e completa (todas as páginas); leitura incompleta
 * interrompe. O banco confere dono e loja de novo em cada função (stock_migration_*).
 */
function requireOwnerOfLinkedStore(
  owner: { data: boolean | null; error: unknown },
  storeId: string,
) {
  if (owner.error || !owner.data) throw new Error("Só o proprietário da loja migra o estoque.");
  if (process.env["MERCADO_PHONE_STORE_ID"] !== storeId || !process.env["MERCADO_PHONE_API_KEY"])
    throw new Error("Mercado Phone não está conectado a esta loja.");
  return { unitId: process.env["MERCADO_PHONE_UNIT_ID"] || undefined };
}

async function readAll<T>(
  read: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
) {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const r = await read(from, from + 999);
    if (r.error) throw dbError("stock-migration", r.error);
    out.push(...(r.data ?? []));
    if ((r.data?.length ?? 0) < 1000) return out;
  }
}

/** Leitura completa e nova do estoque do Mercado Phone (com custo: só o dono chega aqui). */
async function readSource(
  unitId: string | undefined,
): Promise<{ items: SourceItem[]; fetchedAt: string }> {
  const { inventoryAll } = await import("./mercado-phone.server");
  const r = await inventoryAll({ unitId, fresh: true, maxPages: 50 });
  if (!r.complete) {
    throw new Error(
      `A consulta ao Mercado Phone ficou incompleta (${r.items.length} de ${r.total} produtos)` +
        `${r.error ? `: ${r.error}` : ""}${r.retryAfter ? ` Tente de novo em ${r.retryAfter}s.` : ""} Nada foi gravado.`,
    );
  }
  return { items: r.items, fetchedAt: r.fetchedAt };
}

export type MigrationBatch = {
  id: string;
  status: "previa" | "aprovada" | "aplicada" | "concluida" | "substituida";
  fetched_at: string;
  created_at: string;
  approved_at: string | null;
  applied_at: string | null;
  concluded_at: string | null;
  summary: Plan["summary"];
  plan: Plan;
  decisions: Record<string, { choice?: "mesmas" | "manter"; price?: string }>;
  result: MigrationResult | null;
};
export type MigrationResultLine = {
  key: string;
  kind: "aparelho" | "acessorio";
  label: string;
  units: number;
  status: "importado" | "conciliado" | "ajustado" | "mantido" | "pendente";
  reason: string | null;
  localId: string | null;
  priceMissing: boolean;
};
export type MigrationResult = {
  lines: MigrationResultLine[];
  totais: {
    origem: number;
    importadas: number;
    conciliadas: number;
    mantidas: number;
    pendentes: number;
    precoPendente: number;
  };
  replayed?: boolean;
};

/** Situação da migração na loja: configuração (todos os membros) e lotes (só o dono). */
export const stockMigrationState = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const db = context.supabase;
    const member = await db.rpc("is_store_member", { _store_id: data.storeId });
    if (member.error || !member.data) throw new Error("Sem acesso a esta loja.");
    const owner = await db.rpc("is_store_owner", { _store_id: data.storeId });
    const settings = await db
      .from("stock_migration_settings")
      .select("stock_query_enabled, migrated_batch_id")
      .eq("store_id", data.storeId)
      .maybeSingle();
    if (settings.error) throw dbError("stock-migration", settings.error);
    let batches: MigrationBatch[] = [];
    if (owner.data) {
      const r = await db
        .from("stock_migration_batches")
        .select(
          "id, status, fetched_at, created_at, approved_at, applied_at, concluded_at, summary, plan, decisions, result",
        )
        .eq("store_id", data.storeId)
        .neq("status", "substituida")
        .order("created_at", { ascending: false })
        .limit(5);
      if (r.error) throw dbError("stock-migration", r.error);
      batches = (r.data ?? []) as unknown as MigrationBatch[];
    }
    return {
      isOwner: owner.data === true,
      linked:
        process.env["MERCADO_PHONE_STORE_ID"] === data.storeId &&
        Boolean(process.env["MERCADO_PHONE_API_KEY"]),
      stockQueryEnabled: settings.data?.stock_query_enabled ?? true,
      migratedBatchId: settings.data?.migrated_batch_id ?? null,
      batches,
    };
  });

/** Prévia: lê todas as páginas, cruza com Aparelhos e Acessórios e guarda o lote. Não grava estoque. */
export const stockMigrationPreview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), clientToken: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const db = context.supabase;
    const { unitId } = requireOwnerOfLinkedStore(
      await db.rpc("is_store_owner", { _store_id: data.storeId }),
      data.storeId,
    );
    const [{ buildStockMigrationPlan, sourceHash }, source] = await Promise.all([
      import("./stock-migration"),
      readSource(unitId),
    ]);
    const devices = await readAll<LocalDevice>(
      (a, b) =>
        db
          .from("devices")
          .select(
            "id, model, storage, imei1, imei2, serial_number, status, external_ref, sale_price",
          )
          .eq("store_id", data.storeId)
          .order("id")
          .range(a, b) as never,
    );
    const accessories = await readAll<LocalAccessory>(
      (a, b) =>
        db
          .from("accessories")
          .select("id, name, sku, quantity, sale_price, external_ref, archived")
          .eq("store_id", data.storeId)
          .order("id")
          .range(a, b) as never,
    );
    const plan = buildStockMigrationPlan(source.items, devices, accessories);
    const hash = await sourceHash(source.items);
    const store = await db.from("stores").select("name").eq("id", data.storeId).single();
    const saved = await db.rpc("stock_migration_save_preview", {
      _store_id: data.storeId,
      _client_token: data.clientToken,
      _fetched_at: source.fetchedAt,
      _source_hash: hash,
      _summary: plan.summary as unknown as Json,
      _plan: plan as unknown as Json,
      _source: source.items as unknown as Json,
    });
    if (saved.error) throw dbError("stock-migration", saved.error);
    return {
      batchId: saved.data,
      storeName: store.data?.name ?? "",
      fetchedAt: source.fetchedAt,
      plan,
    };
  });

const decisionSchema = z.record(
  z.string().max(300),
  z.object({
    choice: z.enum(["mesmas", "manter"]).optional(),
    price: z
      .string()
      .regex(/^\d{1,10}(\.\d{1,2})?$/)
      .optional(),
  }),
);

/** Aprova a prévia com as decisões do dono (saldos existentes e preços preenchidos na revisão). */
export const stockMigrationApprove = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({ storeId: z.string().uuid(), batchId: z.string().uuid(), decisions: decisionSchema }),
  )
  .handler(async ({ data, context }) => {
    const r = await context.supabase.rpc("stock_migration_approve", {
      _batch_id: data.batchId,
      _decisions: data.decisions as unknown as Json,
    });
    if (r.error) throw dbError("stock-migration", r.error);
    return { ok: true };
  });

/**
 * Virada: lê o Mercado Phone de novo (movimentações pausadas). Se algo mudou desde a prévia aprovada,
 * devolve as diferenças e não grava nada; se está igual, registra os snapshots e aplica a carga.
 */
export const stockMigrationApply = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({ storeId: z.string().uuid(), batchId: z.string().uuid(), paused: z.literal(true) }),
  )
  .handler(
    async ({
      data,
      context,
    }): Promise<
      { changed: true; diff: SourceDiff } | { changed: false; result: MigrationResult }
    > => {
      const db = context.supabase;
      const { unitId } = requireOwnerOfLinkedStore(
        await db.rpc("is_store_owner", { _store_id: data.storeId }),
        data.storeId,
      );
      const batch = await db
        .from("stock_migration_batches")
        .select("id, status, source_hash, result")
        .eq("id", data.batchId)
        .eq("store_id", data.storeId)
        .single();
      if (batch.error) throw new Error("Migração não encontrada.");
      if (batch.data.status === "aplicada" || batch.data.status === "concluida")
        return { changed: false, result: batch.data.result as unknown as MigrationResult };
      const [{ sourceHash, diffSources }, source] = await Promise.all([
        import("./stock-migration"),
        readSource(unitId),
      ]);
      const hash = await sourceHash(source.items);
      if (hash !== batch.data.source_hash) {
        const snap = await db
          .from("stock_migration_snapshots")
          .select("payload")
          .eq("batch_id", data.batchId)
          .eq("kind", "origem_previa")
          .single();
        const before = (snap.data?.payload ?? []) as unknown as SourceItem[];
        return { changed: true, diff: diffSources(before, source.items) };
      }
      const r = await db.rpc("stock_migration_apply", {
        _batch_id: data.batchId,
        _source_hash: hash,
        _source: source.items as unknown as Json,
      });
      if (r.error) throw dbError("stock-migration", r.error);
      return { changed: false, result: r.data as unknown as MigrationResult };
    },
  );

/** Conclusão da virada, depois da conferência do dono. */
export const stockMigrationConclude = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), batchId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const r = await context.supabase.rpc("stock_migration_conclude", { _batch_id: data.batchId });
    if (r.error) throw dbError("stock-migration", r.error);
    return { ok: true };
  });

/** Liga ou desliga a consulta de estoque ao Mercado Phone desta loja (desligar exige a virada concluída). */
export const stockMigrationSetStockQuery = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), enabled: z.boolean() }))
  .handler(async ({ data, context }) => {
    const r = await context.supabase.rpc("stock_migration_set_stock_query", {
      _store_id: data.storeId,
      _enabled: data.enabled,
    });
    if (r.error) throw dbError("stock-migration", r.error);
    return { ok: true };
  });
