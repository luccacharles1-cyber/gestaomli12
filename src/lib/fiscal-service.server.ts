// Orquestração da NFC-e (SOMENTE SERVIDOR): emissão com reconciliação, consulta com espera progressiva,
// cancelamento, webhooks e envio ao cliente. O banco (repo) garante idempotência, uma nota ativa por venda e
// status que nunca regride; aqui decidimos QUANDO falar com o provedor:
//  - timeout/sem resposta ≠ rejeição: a nota vai para "aguardando_consulta" e só é emitida de novo depois de uma
//    consulta dizer que o provedor não a recebeu (sempre com a MESMA referência);
//  - rejeição definitiva não é repetida automaticamente;
//  - envio (WhatsApp/e-mail) nunca chama emissão: uma falha de entrega não gera nova nota.
import {
  FISCAL_STATUS_LABEL,
  nextCheckDelaySeconds,
  type FiscalStatus,
  type NfceSnapshot,
} from "./fiscal";
import {
  FiscalProviderError,
  type FiscalProvider,
  type ProviderCredentials,
  type ProviderOutcome,
} from "./fiscal-provider.server";

export type FiscalDoc = {
  id: string;
  store_id: string;
  sale_id: string;
  status: FiscalStatus;
  environment: "homologacao" | "producao";
  provider: string;
  snapshot: NfceSnapshot;
  attempts: number;
  next_check_at: string | null;
  last_checked_at: string | null;
  authorized_at: string | null;
  cancel_status: "processando" | "rejeitado" | "concluido" | null;
  xml_path: string | null;
  danfe_path: string | null;
};
export type ApplyResult = "aplicado" | "duplicado" | "ignorado";
export interface FiscalRepo {
  apply(
    docId: string,
    status: FiscalStatus | null,
    fields: Record<string, unknown>,
    kind: string,
    eventKey: string | null,
    event: Record<string, unknown>,
  ): Promise<ApplyResult>;
  get(docId: string): Promise<FiscalDoc>;
  saveFile(
    doc: FiscalDoc,
    kind: "xml" | "danfe",
    file: { bytes: Uint8Array; mime: string },
  ): Promise<string>;
}
export type FiscalCtx = {
  repo: FiscalRepo;
  provider: FiscalProvider;
  cred: ProviderCredentials;
  now?: () => Date;
  actor?: string | null;
};

const iso = (ctx: FiscalCtx, plusSeconds = 0) =>
  new Date((ctx.now?.() ?? new Date()).getTime() + plusSeconds * 1000).toISOString();

/** Resultado do provedor → status + campos gravados. nao_encontrada não muda o status. */
export function outcomeToUpdate(o: ProviderOutcome): {
  status: FiscalStatus | null;
  fields: Record<string, unknown>;
} {
  const base: Record<string, unknown> = {};
  if (o.code != null) base["status_code"] = String(o.code);
  if (o.message != null) base["status_message"] = String(o.message).slice(0, 500);
  for (const [k, v] of [
    ["chave", o.chave],
    ["numero", o.numero],
    ["serie", o.serie],
    ["protocolo", o.protocolo],
    ["authorized_at", o.authorizedAt],
    ["qrcode_url", o.qrcodeUrl],
  ] as const)
    if (v != null) base[k] = v;
  if (o.cancel) {
    base["cancel_status"] = o.cancel.state;
    if (o.cancel.code != null) base["cancel_code"] = String(o.cancel.code);
    if (o.cancel.message != null) base["cancel_message"] = String(o.cancel.message).slice(0, 500);
    if (o.cancel.protocolo) base["cancel_protocol"] = o.cancel.protocolo;
    if (o.cancel.at) base["cancelled_at"] = o.cancel.at;
  }
  switch (o.state) {
    case "processando":
      return { status: "processando", fields: base };
    case "autorizada":
      return { status: "autorizada", fields: base };
    case "rejeitada":
      return { status: "rejeitada", fields: base };
    case "denegada":
      return { status: "denegada", fields: base };
    case "cancelada":
      return {
        status: o.cancel?.state === "concluido" || !o.cancel ? "cancelada" : "autorizada",
        fields: base,
      };
    default:
      return { status: null, fields: base };
  }
}

async function record(
  ctx: FiscalCtx,
  doc: FiscalDoc,
  o: ProviderOutcome,
  kind: string,
  eventKey: string | null,
) {
  const { status, fields } = outcomeToUpdate(o);
  fields["attempts"] = doc.attempts + 1;
  fields["last_checked_at"] = iso(ctx);
  fields["next_check_at"] =
    status === "processando" ? iso(ctx, nextCheckDelaySeconds(doc.attempts + 1)) : null;
  await ctx.repo.apply(doc.id, status, fields, kind, eventKey, {
    state: o.state,
    code: o.code ?? null,
    actor: ctx.actor ?? null,
  });
  const fresh = await ctx.repo.get(doc.id);
  if (fresh.status === "autorizada") await storeFiles(ctx, fresh);
  return ctx.repo.get(doc.id);
}

async function communicationFailure(
  ctx: FiscalCtx,
  doc: FiscalDoc,
  e: FiscalProviderError,
  kind: string,
) {
  await ctx.repo.apply(
    doc.id,
    "aguardando_consulta",
    {
      attempts: doc.attempts + 1,
      last_checked_at: iso(ctx),
      next_check_at: iso(ctx, nextCheckDelaySeconds(doc.attempts + 1)),
      status_message: `Sem resposta conclusiva do provedor: ${e.message}`.slice(0, 500),
    },
    kind,
    null,
    { uncertain: true, actor: ctx.actor ?? null },
  );
  return ctx.repo.get(doc.id);
}

/** XML e DANFE oficiais, guardados no bucket privado assim que a nota é autorizada (uma vez). */
async function storeFiles(ctx: FiscalCtx, doc: FiscalDoc) {
  for (const kind of ["xml", "danfe"] as const) {
    if (kind === "xml" ? doc.xml_path : doc.danfe_path) continue;
    try {
      const f = await ctx.provider.file(ctx.cred, doc.id, kind);
      const path = await ctx.repo.saveFile(doc, kind, f);
      await ctx.repo.apply(
        doc.id,
        null,
        { [`${kind}_path`]: path },
        `arquivo_${kind}`,
        `arquivo_${kind}`,
        { actor: ctx.actor ?? null },
      );
    } catch (e) {
      // Sem o arquivo agora, a próxima consulta tenta de novo; a autorização continua valendo.
      console.error("[fiscal] arquivo", kind, e instanceof Error ? e.message : e);
    }
  }
}

/**
 * Emite (ou reconcilia) a nota. Seguro para cliques repetidos: nota já resolvida volta como está; nota com resposta
 * incerta é CONSULTADA primeiro e só é reenviada (mesma referência) se o provedor não a tiver recebido.
 */
export async function emitDocument(ctx: FiscalCtx, doc: FiscalDoc): Promise<FiscalDoc> {
  if (["autorizada", "rejeitada", "denegada", "cancelada"].includes(doc.status)) return doc;
  if (doc.status !== "em_validacao" || doc.attempts > 0) {
    let found: ProviderOutcome;
    try {
      found = await ctx.provider.consult(ctx.cred, doc.id);
    } catch (e) {
      if (e instanceof FiscalProviderError) return communicationFailure(ctx, doc, e, "consulta");
      throw e;
    }
    if (found.state !== "nao_encontrada") return record(ctx, doc, found, "consulta", null);
  }
  try {
    const o = await ctx.provider.emit(ctx.cred, doc.id, doc.snapshot);
    return record(ctx, doc, o, "emissao", null);
  } catch (e) {
    if (!(e instanceof FiscalProviderError)) throw e;
    if (e.permanent && !e.uncertain) {
      await ctx.repo.apply(
        doc.id,
        "rejeitada",
        {
          attempts: doc.attempts + 1,
          last_checked_at: iso(ctx),
          next_check_at: null,
          status_code: e.code,
          status_message: e.message.slice(0, 500),
        },
        "emissao",
        null,
        { permanent: true, actor: ctx.actor ?? null },
      );
      return ctx.repo.get(doc.id);
    }
    return communicationFailure(ctx, doc, e, "emissao");
  }
}

/** "Consultar situação": respeita a espera progressiva, salvo pedido explícito do usuário (com piso de 10 s). */
export async function refreshDocument(
  ctx: FiscalCtx,
  doc: FiscalDoc,
  manual: boolean,
): Promise<FiscalDoc> {
  const now = (ctx.now?.() ?? new Date()).getTime();
  const last = doc.last_checked_at ? Date.parse(doc.last_checked_at) : 0;
  const nextAt = doc.next_check_at ? Date.parse(doc.next_check_at) : 0;
  if (manual ? now - last < 10_000 : nextAt > now) return doc;
  if (doc.status === "em_validacao" && doc.attempts === 0) return doc;
  let o: ProviderOutcome;
  try {
    o = await ctx.provider.consult(ctx.cred, doc.id);
  } catch (e) {
    if (e instanceof FiscalProviderError) {
      if (doc.status === "autorizada" || doc.status === "cancelada") return doc; // nota resolvida não volta a "aguardando"
      return communicationFailure(ctx, doc, e, "consulta");
    }
    throw e;
  }
  if (o.state === "nao_encontrada") {
    await ctx.repo.apply(
      doc.id,
      null,
      {
        last_checked_at: iso(ctx),
        status_message:
          "O provedor não recebeu esta nota. Use “Emitir NFC-e” para enviá-la de novo (mesma referência).",
      },
      "consulta",
      null,
      { state: o.state, actor: ctx.actor ?? null },
    );
    return ctx.repo.get(doc.id);
  }
  return record(ctx, doc, o, "consulta", null);
}

/** Cancelamento fiscal (o servidor já validou permissão, prazo e justificativa em fiscal_cancel_start). */
export async function cancelDocument(
  ctx: FiscalCtx,
  doc: FiscalDoc,
  reason: string,
): Promise<FiscalDoc> {
  try {
    const o = await ctx.provider.cancel(ctx.cred, doc.id, reason);
    const cancel = o.cancel ?? {
      state: o.state === "cancelada" ? ("concluido" as const) : ("processando" as const),
    };
    return record(
      ctx,
      doc,
      { ...o, state: cancel.state === "concluido" ? "cancelada" : "autorizada", cancel },
      "cancelamento",
      null,
    );
  } catch (e) {
    if (!(e instanceof FiscalProviderError)) throw e;
    const rejected = e.permanent && !e.uncertain;
    await ctx.repo.apply(
      doc.id,
      null,
      rejected
        ? {
            cancel_status: "rejeitado",
            cancel_code: e.code,
            cancel_message: e.message.slice(0, 500),
          }
        : { cancel_message: `Sem resposta conclusiva do provedor: ${e.message}`.slice(0, 500) },
      "cancelamento",
      null,
      { uncertain: !rejected, actor: ctx.actor ?? null },
    );
    return ctx.repo.get(doc.id);
  }
}

/** Evento de webhook já autenticado: repetido é ignorado (event_key); fora de ordem não faz o status regredir. */
export async function applyWebhookEvent(
  ctx: FiscalCtx,
  doc: FiscalDoc,
  outcome: ProviderOutcome,
  eventKey: string,
): Promise<ApplyResult> {
  const { status, fields } = outcomeToUpdate(outcome);
  const r = await ctx.repo.apply(doc.id, status, fields, "webhook", eventKey, {
    state: outcome.state,
    code: outcome.code ?? null,
  });
  if (r === "aplicado") {
    const fresh = await ctx.repo.get(doc.id);
    if (fresh.status === "autorizada") await storeFiles(ctx, fresh);
  }
  return r;
}

export const statusText = (s: FiscalStatus) => FISCAL_STATUS_LABEL[s];
