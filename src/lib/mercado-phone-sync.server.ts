// Sincronização de uma venda do Gestão MLI com o Mercado Phone — SOMENTE SERVIDOR.
// Garantias:
//  - uma linha por venda (mercado_phone_sales.sale_id) e um só "dono" do envio por vez (claim atômico);
//  - depois de um envio incerto (tempo esgotado, rede, 5xx ou envio interrompido), a venda remota é
//    procurada pela marca [mli:<sale_id>] ANTES de qualquer reenvio — nunca dois lançamentos;
//  - com o envio desativado, a venda é montada e conferida, mas nada sai para o Mercado Phone.
import type { BuildResult, MpSalePayload } from "./mercado-phone-sales";
import { findRemoteByMarker } from "./mercado-phone-sales";
import type { PostSaleResult } from "./mercado-phone.server";
import { dbError } from "@/lib/public-error";

export type SyncStatus = "pendente" | "enviando" | "sincronizada" | "erro" | "incerta";
export type SyncRow = {
  sale_id: string; store_id: string; status: SyncStatus; remote_id: number | null; attempts: number;
  last_error: string | null; payload: unknown; simulated: boolean; updated_at: string;
};

export interface SyncRepo {
  ensure(saleId: string, storeId: string): Promise<SyncRow>;
  /** Passa para "enviando" só se o status atual estiver em `from` (ou "enviando" parado desde antes de `staleBefore`). */
  claim(saleId: string, from: SyncStatus[], staleBefore: string): Promise<SyncRow | null>;
  update(saleId: string, patch: Partial<SyncRow> & { synced_at?: string | null }): Promise<SyncRow>;
}

export type SyncDeps = {
  repo: SyncRepo;
  enabled: boolean;
  build: () => Promise<BuildResult>;
  post: (payload: MpSalePayload) => Promise<PostSaleResult>;
  remoteOfDay: () => Promise<{ ok: true; items: { id: number | null; observacao?: string | null }[] } | { ok: false; error: string }>;
  now?: () => Date;
};

const STALE_MS = 2 * 60_000;

export async function syncSale(saleId: string, storeId: string, d: SyncDeps): Promise<SyncRow> {
  const now = d.now ?? (() => new Date());
  const row = await d.repo.ensure(saleId, storeId);
  if (row.status === "sincronizada") return row;
  const staleBefore = new Date(now().getTime() - STALE_MS).toISOString();
  if (row.status === "enviando" && row.updated_at > staleBefore) return row; // outro envio em andamento

  const wasUncertain = row.status === "incerta" || row.status === "enviando";
  const claimed = await d.repo.claim(saleId, ["pendente", "erro", "incerta"], staleBefore);
  if (!claimed) return (await d.repo.ensure(saleId, storeId));
  const stamp = () => now().toISOString();

  // 1) Envio anterior incerto: confere o registro remoto antes de qualquer reenvio.
  if (wasUncertain) {
    const remote = await d.remoteOfDay();
    if (!remote.ok) return d.repo.update(saleId, { status: "incerta", last_error: `Não foi possível conferir se a venda já está no Mercado Phone: ${remote.error}`, updated_at: stamp() });
    const found = findRemoteByMarker(remote.items, saleId);
    if (found) return d.repo.update(saleId, { status: "sincronizada", remote_id: found, last_error: null, simulated: false, updated_at: stamp(), synced_at: stamp() });
  }

  // 2) Monta e confere a venda (aparelhos pelo IMEI, pagamentos, totais).
  const built = await d.build();
  if (!built.ok) return d.repo.update(saleId, { status: "erro", last_error: built.problems.join(" "), updated_at: stamp() });

  // 3) Envio desativado: guarda o que SERIA enviado, para conferência.
  if (!d.enabled) {
    return d.repo.update(saleId, { status: "pendente", payload: built.payload, simulated: true, last_error: "Envio de vendas ao Mercado Phone desativado. Venda montada e conferida; nada foi enviado.", updated_at: stamp() });
  }

  // 4) Envia.
  const attempts = row.attempts + 1;
  const r = await d.post(built.payload);
  const base = { payload: built.payload, simulated: false, attempts, updated_at: stamp() };
  switch (r.kind) {
    case "created": return d.repo.update(saleId, { ...base, status: "sincronizada", remote_id: r.remoteId, last_error: null, synced_at: stamp() });
    case "uncertain": return d.repo.update(saleId, { ...base, status: "incerta", last_error: r.error });
    case "rate_limited": return d.repo.update(saleId, { ...base, attempts: row.attempts, status: "pendente", last_error: r.error });
    case "rejected": return d.repo.update(saleId, { ...base, status: "erro", last_error: r.error });
  }
}

/** Repositório real: tabela mercado_phone_sales via cliente admin (service role). */
export function supabaseRepo(admin: any): SyncRepo {
  const sel = "sale_id,store_id,status,remote_id,attempts,last_error,payload,simulated,updated_at";
  return {
    async ensure(saleId, storeId) {
      await admin.from("mercado_phone_sales").upsert({ sale_id: saleId, store_id: storeId }, { onConflict: "sale_id", ignoreDuplicates: true });
      const r = await admin.from("mercado_phone_sales").select(sel).eq("sale_id", saleId).single();
      if (r.error) throw dbError("mercado-phone-sync", r.error);
      return r.data as SyncRow;
    },
    async claim(saleId, from, staleBefore) {
      const r = await admin.rpc("mercado_phone_claim", { _sale_id: saleId, _from: from, _stale_before: staleBefore });
      if (r.error) throw dbError("mercado-phone-sync", r.error);
      const row = Array.isArray(r.data) ? r.data[0] : r.data;
      return (row as SyncRow) ?? null;
    },
    async update(saleId, patch) {
      const r = await admin.from("mercado_phone_sales").update(patch).eq("sale_id", saleId).select(sel).single();
      if (r.error) throw dbError("mercado-phone-sync", r.error);
      return r.data as SyncRow;
    },
  };
}
