// Espelho do Mercado Phone — uma rodada, SOMENTE SERVIDOR. Chamada por runMercadoPhoneImport quando
// `mercado_phone_import_state.mirror` está ligado (a trava de intervalo já foi obtida lá).
// Leitura incompleta interrompe a rodada: o espelho nunca remove nada com base em dados parciais.
import { createHash } from "node:crypto";
import * as mp from "./mercado-phone.server";
import { publicDbMessage } from "./public-error";
import type { MpRemoteSale } from "./mercado-phone-import";
import { isConcluded, toMirrorSale, toMirrorStock, type MirrorInv } from "./mercado-phone-mirror";

export type MirrorSummary = {
  mirror: true;
  found: number;
  imported: number;
  updated: number;
  removed: number;
  errors: number;
  ignored: number;
  skipped: number;
  problems: string[];
  error: string | null;
};

const hashOf = (s: MpRemoteSale) => createHash("sha256").update(JSON.stringify(s)).digest("hex");

export async function runMirror(opts: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- cliente admin do Supabase (service role)
  admin: any;
  storeId: string;
  unitId?: string | undefined;
  from: string;
  to: string;
}): Promise<MirrorSummary> {
  const { admin, storeId, unitId, from, to } = opts;
  const out: MirrorSummary = {
    mirror: true,
    found: 0,
    imported: 0,
    updated: 0,
    removed: 0,
    errors: 0,
    ignored: 0,
    skipped: 0,
    problems: [],
    error: null,
  };
  const problem = (label: string, e: { message?: string; code?: string }) => {
    console.error("[mercado-phone-mirror]", label, e.code ?? "", e.message ?? "");
    out.errors++;
    out.problems.push(`${label}: ${publicDbMessage(e)}`);
  };

  const remote = await mp.mpSalesRange(from, to, { unitId });
  if (!remote.ok) return { ...out, error: remote.error };
  if (!remote.complete)
    return { ...out, error: "O Mercado Phone não devolveu todas as vendas. Nada foi alterado." };
  const all = remote.items as MpRemoteSale[];
  const sales = all.filter((s) => s.id && isConcluded(s));
  out.found = sales.length;
  out.ignored = all.length - sales.length;

  const known = new Map<string, string | null>();
  const ids = sales.map((s) => String(s.id));
  for (let i = 0; i < ids.length; i += 200) {
    const r = await admin
      .from("historical_sales")
      .select("source_sale_id,mirror_hash")
      .eq("store_id", storeId)
      .in("source_sale_id", ids.slice(i, i + 200));
    if (r.error) return { ...out, error: "Não foi possível ler as vendas já gravadas." };
    for (const h of r.data ?? []) known.set(h.source_sale_id, h.mirror_hash);
  }
  const todo = sales.filter((s) => known.get(String(s.id)) !== hashOf(s));
  out.skipped = sales.length - todo.length;

  const stock = await mp.inventoryAll({ unitId, fresh: true });
  if (!stock.complete)
    return {
      ...out,
      error: `Estoque do Mercado Phone indisponível agora. ${stock.error ?? ""}`.trim(),
    };
  if (todo.length) {
    // Produtos sem saldo (já vendidos): só para saber IMEI, nome e custo das vendas novas ou alteradas.
    const zero = await mp.inventoryAll({ unitId, zeroed: true });
    if (!zero.complete)
      return {
        ...out,
        error: `Estoque do Mercado Phone indisponível agora. ${zero.error ?? ""}`.trim(),
      };
    const inv = new Map<number, MirrorInv>();
    for (const i of [...zero.items, ...stock.items]) if (i.id) inv.set(i.id, i);
    for (const s of todo) {
      const r = await admin.rpc("mp_mirror_sale", {
        _store_id: storeId,
        _sale: toMirrorSale(s, inv),
        _hash: hashOf(s),
      });
      if (r.error) problem(`Venda nº ${s.id}`, r.error);
      else if (r.data?.status === "criada") out.imported++;
      else out.updated++;
    }
  }
  if (ids.length) {
    const rm = await admin.rpc("mp_mirror_remove_missing", {
      _store_id: storeId,
      _from: from,
      _to: to,
      _ids: sales.map((s) => s.id),
    });
    if (rm.error) problem("Vendas canceladas", rm.error);
    else out.removed = Number(rm.data ?? 0);
  }
  const st = await admin.rpc("mp_mirror_stock", {
    _store_id: storeId,
    _items: toMirrorStock(stock.items),
  });
  if (st.error) problem("Estoque", st.error);
  else for (const p of (st.data?.problems ?? []) as string[]) out.problems.push(p);
  return out;
}
