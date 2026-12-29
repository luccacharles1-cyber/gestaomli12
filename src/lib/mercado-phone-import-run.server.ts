// Mercado Phone → Gestão MLI: uma rodada de importação das vendas do PDV — SOMENTE SERVIDOR.
// Usada pela tela de Vendas (server function, com a sessão de quem está logado) e pela tarefa agendada
// da Netlify (sem sessão, em nome do dono da loja). Idempotente: cada venda remota vira no máximo uma venda
// no Gestão, e o banco recusa rodadas mais próximas que `minInterval` (mercado_phone_import_claim).
import * as mp from "./mercado-phone.server";
import * as imp from "./mercado-phone-import";
import { runMirror, type MirrorSummary } from "./mercado-phone-mirror-run.server";
import { dbError } from "@/lib/public-error";

export type ImportSummary = {
  found: number;
  imported: number;
  errors: number;
  ignored: number;
  skipped: number;
  error: string | null;
};
export type ImportRunResult =
  | { ran: false; reason: "not_configured" | "recent"; summary: null }
  | { ran: true; reason: null; summary: ImportSummary | MirrorSummary };

export async function runMercadoPhoneImport(opts: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- cliente admin do Supabase (service role)
  admin: any;
  storeId: string;
  actorId: string;
  unitId?: string | undefined;
  minInterval: string;
  force?: boolean;
  retryRemoteId?: number | undefined;
}): Promise<ImportRunResult> {
  const { admin, storeId, actorId, unitId, force = false, retryRemoteId } = opts;
  const st = await admin
    .from("mercado_phone_import_state")
    .select("import_from,mirror")
    .eq("store_id", storeId)
    .maybeSingle();
  if (!st.data) return { ran: false, reason: "not_configured", summary: null };
  const claim = await admin.rpc("mercado_phone_import_claim", {
    _store_id: storeId,
    _min_interval: opts.minInterval,
  });
  if (claim.error) throw dbError("mercado-phone-import-run", claim.error);
  if (!claim.data) return { ran: false, reason: "recent", summary: null };

  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const summary: ImportSummary = {
    found: 0,
    imported: 0,
    errors: 0,
    ignored: 0,
    skipped: 0,
    error: null,
  };
  // Espelho ligado: vendas e estoque seguem o Mercado Phone (0077), sem passar pela importação abaixo.
  if (st.data.mirror) {
    const mirrored = await runMirror({
      admin,
      storeId,
      unitId,
      from: st.data.import_from,
      to: today,
    });
    await admin
      .from("mercado_phone_import_state")
      .update({ last_result: { ...mirrored, at: new Date().toISOString() } })
      .eq("store_id", storeId);
    return { ran: true, reason: null, summary: mirrored };
  }
  const finish = async (): Promise<ImportRunResult> => {
    await admin
      .from("mercado_phone_import_state")
      .update({ last_result: { ...summary, at: new Date().toISOString() } })
      .eq("store_id", storeId);
    return { ran: true, reason: null, summary };
  };

  const remote = await mp.mpSalesRange(st.data.import_from, today, { unitId });
  if (!remote.ok) {
    summary.error = remote.error;
    return finish();
  }
  const sales = remote.items as imp.MpRemoteSale[];
  summary.found = sales.length;
  const ids = sales.map((s) => s.id).filter((x): x is number => typeof x === "number");
  const done = ids.length
    ? ((
        await admin
          .from("mercado_phone_imports")
          .select("remote_id,status,attempts")
          .eq("store_id", storeId)
          .in("remote_id", ids)
      ).data ?? [])
    : [];
  const prev = new Map<number, { status: string; attempts: number }>(
    done.map((d: { remote_id: number; status: string; attempts: number }) => [
      Number(d.remote_id),
      d,
    ]),
  );
  const todo = sales.filter(
    (s) =>
      s.id &&
      (!prev.has(s.id) ||
        (prev.get(s.id)!.status === "erro" &&
          (force || retryRemoteId === s.id || prev.get(s.id)!.attempts < 3))),
  );
  summary.skipped = sales.length - todo.length;
  if (!todo.length) return finish();

  // Estoque do Mercado Phone (com e sem saldo) para saber IMEI, nome e custo de cada produtoId: 1 leitura em cache.
  const [pos, zero] = await Promise.all([
    mp.inventoryAll({ unitId }),
    mp.inventoryAll({ unitId, zeroed: true }),
  ]);
  if (!pos.complete || !zero.complete) {
    summary.error =
      `Estoque do Mercado Phone indisponível agora. ${pos.error ?? zero.error ?? ""}`.trim();
    return finish();
  }
  const inv = new Map<number, imp.MpInvLite>();
  for (const i of [...pos.items, ...zero.items]) if (i.id) inv.set(i.id, i);

  const record = (
    s: {
      id: number | null;
      dataVenda?: string | null;
      totalVenda?: number | null;
      clienteNome?: string | null;
      cliente?: { nome?: string | null } | null;
    },
    status: "erro" | "ignorada",
    err: string,
  ) =>
    admin.from("mercado_phone_imports").upsert({
      store_id: storeId,
      remote_id: s.id,
      status,
      last_error: err.slice(0, 500),
      remote_date: imp.remoteDateToIso(s.dataVenda),
      remote_total: s.totalVenda ?? null,
      client_name: s.cliente?.nome ?? s.clienteNome ?? null,
      attempts: (prev.get(s.id!)?.attempts ?? 0) + 1,
      updated_at: new Date().toISOString(),
    });
  for (const s of todo) {
    const m = imp.mapRemoteSale(s, inv);
    if (m.kind === "ignore") {
      summary.ignored++;
      await record(s, "ignorada", m.reason);
      continue;
    }
    if (m.kind === "error") {
      summary.errors++;
      await record(s, "erro", m.reason);
      continue;
    }
    // Venda já trazida pelo histórico (XLS): não importa de novo para não contar duas vezes.
    const imeis = m.payload.items
      .filter((i) => i.kind === "device")
      .flatMap((i) => [i.imei1, i.imei2])
      .filter((x): x is string => !!x);
    if (imeis.length) {
      const inHistory = await admin
        .from("historical_sale_items")
        .select("imei")
        .eq("store_id", storeId)
        .in("imei", imeis)
        .limit(1);
      if (inHistory.error) {
        summary.errors++;
        await record(s, "erro", "Não foi possível conferir o histórico importado.");
        continue;
      }
      if (inHistory.data?.length) {
        summary.ignored++;
        await record(
          s,
          "ignorada",
          "Venda já está no histórico importado do Mercado Phone (mesmo IMEI).",
        );
        continue;
      }
    }
    const res = await admin.rpc("import_mercado_phone_sale", {
      _store_id: storeId,
      _actor: actorId,
      _remote: m.payload,
    });
    if (res.error) {
      summary.errors++;
      await record(s, "erro", res.error.message);
    } else summary.imported++;
  }
  return finish();
}
