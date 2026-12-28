// NFC-e: server functions. Permissões (conferidas no banco com o cliente do usuário antes de qualquer acesso admin):
//  ver notas = register_sales ou view_contracts (fiscal_can_view); emitir/consultar/enviar = register_sales;
//  cancelar = cancel_sales; configuração, credenciais e regras = proprietário. A loja vem da requisição, mas só vale
//  depois dessas checagens, e todo acesso admin filtra por store_id.
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { dbError } from "@/lib/public-error";

/* eslint-disable @typescript-eslint/no-explicit-any */
const uuid = z.string().uuid();
const env = z.enum(["homologacao", "producao"]);

async function check(
  db: any,
  fn: "fiscal_can_view" | "is_store_owner" | "has_store_permission",
  args: Record<string, string>,
  msg: string,
) {
  const r = await db.rpc(fn, args);
  if (r.error || r.data !== true) throw new Error(msg);
}
const canView = (db: any, s: string) =>
  check(db, "fiscal_can_view", { _store: s }, "Sem permissão para ver notas fiscais.");
const canEmit = (db: any, s: string) =>
  check(
    db,
    "has_store_permission",
    { _store_id: s, _perm: "register_sales" },
    "Sem permissão para emitir ou enviar notas fiscais.",
  );
const canCancel = (db: any, s: string) =>
  check(
    db,
    "has_store_permission",
    { _store_id: s, _perm: "cancel_sales" },
    "Sem permissão para cancelar notas fiscais.",
  );
const isOwner = (db: any, s: string) =>
  check(
    db,
    "is_store_owner",
    { _store_id: s },
    "Somente o proprietário altera a configuração fiscal.",
  );

function baseUrl(): string {
  const configured = (process.env["VITE_PUBLIC_APP_URL"] ?? "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  return new URL(getRequest().url).origin;
}

async function deps() {
  const [store, fiscal, provider, service, delivery, wa] = await Promise.all([
    import("./fiscal-store.server"),
    import("./fiscal"),
    import("./fiscal-provider.server"),
    import("./fiscal-service.server"),
    import("./fiscal-delivery.server"),
    import("./whatsapp-send.server"),
  ]);
  return {
    ...store,
    ...fiscal,
    ...provider,
    ...service,
    ...delivery,
    sendWhatsappToPhone: wa.sendWhatsappToPhone,
  };
}

/** Tudo que a tela de configuração e a seção da venda precisam — nunca segredos. */
export const fiscalOverview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: uuid }))
  .handler(async ({ data, context }) => {
    await canView(context.supabase, data.storeId);
    const d = await deps();
    const db = await d.admin();
    const cfg = await d.loadFiscalConfig(db, data.storeId);
    const s = cfg.settings;
    const info = d.providerInfo(s?.provider);
    const today = new Date().toISOString().slice(0, 10);
    const wa = await db
      .from("whatsapp_connections")
      .select("id")
      .eq("store_id", data.storeId)
      .maybeSingle();
    return {
      settings: s,
      credentialStatus: cfg.statusByEnv,
      rules: cfg.ruleByKind,
      accessoryRules: cfg.accessoryRules,
      providers: d.providerOptions(),
      providerNeeds: info?.needs ?? null,
      pendencies: [
        ...d.emitterPendencies(s),
        ...d.providerPendencies(
          s,
          info,
          s ? (cfg.statusByEnv[s.environment] ?? null) : null,
          today,
        ),
      ],
      channels: { whatsapp: Boolean(wa.data), email: false },
      encryptionReady: (process.env["FISCAL_ENCRYPTION_KEY"]?.trim().length ?? 0) >= 32,
    };
  });

export const fiscalSaveSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      storeId: uuid,
      settings: z.object({
        legal_name: z.string().max(200).nullable(),
        trade_name: z.string().max(200).nullable(),
        cnpj: z.string().max(20).nullable(),
        ie: z.string().max(20).nullable(),
        crt: z.number().int().min(1).max(4).nullable(),
        street: z.string().max(200).nullable(),
        street_number: z.string().max(20).nullable(),
        complement: z.string().max(100).nullable(),
        district: z.string().max(100).nullable(),
        city: z.string().max(100).nullable(),
        city_ibge: z.string().max(7).nullable(),
        uf: z.string().max(2).nullable(),
        cep: z.string().max(10).nullable(),
        phone: z.string().max(20).nullable(),
        provider: z.string().max(40).nullable(),
        environment: env,
        serie: z.number().int().min(0).max(999),
        consumer_id_threshold: z.string().max(20).nullable(),
        cancel_window_minutes: z.number().int().min(1).max(30),
        pix_tpag: z.enum(["17", "20"]).nullable(),
        auto_send_whatsapp: z.boolean(),
        auto_send_email: z.boolean(),
        whatsapp_template_name: z.string().max(512).nullable(),
        whatsapp_template_lang: z.string().max(15),
        homolog_recipients: z.array(z.string().max(120)).max(10),
      }),
    }),
  )
  .handler(async ({ data, context }) => {
    await isOwner(context.supabase, data.storeId);
    const r = await (context.supabase as any).rpc("fiscal_settings_save", {
      _store: data.storeId,
      _s: data.settings,
    });
    if (r.error) throw dbError("fiscal-config", r.error);
    return { ok: true };
  });

/** Credenciais: cifradas aqui e gravadas sem volta; a tela só recebe "cadastrado", os 4 últimos e a validade. */
export const fiscalSaveCredentials = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      storeId: uuid,
      environment: env,
      token: z.string().min(8).max(500).optional(),
      certificate: z
        .object({
          pfxBase64: z.string().min(100).max(200_000),
          password: z.string().min(1).max(200),
          validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        })
        .optional(),
      csc: z
        .object({ id: z.string().regex(/^\d{1,6}$/), value: z.string().min(16).max(64) })
        .optional(),
      webhookSecret: z.string().min(16).max(500).optional(),
      clear: z
        .array(z.enum(["token", "certificate", "csc", "webhookSecret"]))
        .max(4)
        .default([]),
    }),
  )
  .handler(async ({ data, context }) => {
    await isOwner(context.supabase, data.storeId);
    const d = await deps();
    const db = await d.admin();
    const e = data.environment;
    const seal = (v: string) => d.sealFiscal(v, data.storeId, e);
    const cred: Record<string, unknown> = {
      store_id: data.storeId,
      environment: e,
      updated_at: new Date().toISOString(),
    };
    const status: Record<string, unknown> = {
      store_id: data.storeId,
      environment: e,
      updated_at: new Date().toISOString(),
      updated_by: context.userId,
    };
    const put = (c: Record<string, unknown>, s: Record<string, unknown>) => {
      Object.assign(cred, c);
      Object.assign(status, s);
    };
    if (data.token)
      put({ token_enc: seal(data.token) }, { has_token: true, token_last4: data.token.slice(-4) });
    if (data.certificate)
      put(
        {
          certificate_enc: seal(data.certificate.pfxBase64),
          certificate_password_enc: seal(data.certificate.password),
        },
        { has_certificate: true, certificate_valid_until: data.certificate.validUntil },
      );
    if (data.csc) put({ csc_enc: seal(data.csc.value) }, { has_csc: true, csc_id: data.csc.id });
    if (data.webhookSecret)
      put({ webhook_secret_enc: seal(data.webhookSecret) }, { has_webhook_secret: true });
    for (const c of data.clear) {
      if (c === "token") put({ token_enc: null }, { has_token: false, token_last4: null });
      if (c === "certificate")
        put(
          { certificate_enc: null, certificate_password_enc: null },
          { has_certificate: false, certificate_valid_until: null },
        );
      if (c === "csc") put({ csc_enc: null }, { has_csc: false, csc_id: null });
      if (c === "webhookSecret") put({ webhook_secret_enc: null }, { has_webhook_secret: false });
    }
    const a = await db
      .from("fiscal_credentials")
      .upsert(cred, { onConflict: "store_id,environment" });
    if (a.error) throw dbError("fiscal-cred", a.error);
    const b = await db
      .from("fiscal_credential_status")
      .upsert(status, { onConflict: "store_id,environment" });
    if (b.error) throw dbError("fiscal-cred", b.error);
    await db.from("audit_log").insert({
      store_id: data.storeId,
      actor: context.userId,
      action: `fiscal_credenciais_${e}`,
      entity: "fiscal_credentials",
      entity_id: data.storeId,
    });
    return { ok: true };
  });

const ruleSchema = z.object({
  ncm: z.string().max(10).nullable(),
  cest: z.string().max(9).nullable(),
  origem: z.number().int().min(0).max(8).nullable(),
  cfop: z.string().max(5).nullable(),
  cst_icms: z.string().max(3).nullable(),
  icms_aliquota: z.string().max(6).nullable(),
  pis_cst: z.string().max(2).nullable().optional(),
  cofins_cst: z.string().max(2).nullable().optional(),
  ibscbs_cst: z.string().max(3).nullable().optional(),
  ibscbs_class: z.string().max(6).nullable().optional(),
  unidade: z.string().max(6).nullable().optional(),
  gtin: z.string().max(14).nullable(),
});
export const fiscalSaveRule = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      storeId: uuid,
      kind: z.enum(["aparelho_novo", "aparelho_seminovo", "acessorio"]),
      rule: ruleSchema,
      validated: z.boolean(),
    }),
  )
  .handler(async ({ data, context }) => {
    const r = await (context.supabase as any).rpc("fiscal_rule_save", {
      _store: data.storeId,
      _kind: data.kind,
      _r: data.rule,
      _validated: data.validated,
    });
    if (r.error) throw dbError("fiscal-regra", r.error);
    return { ok: true };
  });
export const fiscalSaveAccessoryRule = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: uuid, accessoryId: uuid, rule: ruleSchema.nullable() }))
  .handler(async ({ data, context }) => {
    const r = await (context.supabase as any).rpc("accessory_fiscal_save", {
      _store: data.storeId,
      _accessory: data.accessoryId,
      _r: data.rule,
    });
    if (r.error) throw dbError("fiscal-regra", r.error);
    return { ok: true };
  });

const reviewOptions = z.object({
  identifyConsumer: z.boolean(),
  consumerFinalConfirmed: z.boolean(),
});

async function prepare(
  context: any,
  storeId: string,
  saleId: string,
  options: z.infer<typeof reviewOptions>,
) {
  const d = await deps();
  const db = await d.admin();
  const cfg = await d.loadFiscalConfig(db, storeId);
  const input = await d.loadSaleInput(context.supabase, storeId, saleId);
  const s = cfg.settings;
  const info = d.providerInfo(s?.provider);
  const today = new Date().toISOString().slice(0, 10);
  const pendencies = [
    ...d.emitterPendencies(s),
    ...d.providerPendencies(s, info, s ? (cfg.statusByEnv[s.environment] ?? null) : null, today),
  ];
  let snapshot = null;
  if (s) {
    const built = d.buildNfce({
      input,
      settings: s,
      rules: cfg.ruleByKind,
      accessoryRules: cfg.accessoryRules,
      options,
    });
    snapshot = built.snapshot;
    pendencies.push(...built.pendencies);
  }
  return { d, db, cfg, input, snapshot, pendencies };
}

/** Revisão antes de emitir: dados calculados no servidor a partir da venda gravada + pendências. */
export const fiscalReview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: uuid, saleId: uuid, options: reviewOptions }))
  .handler(async ({ data, context }) => {
    await canEmit(context.supabase, data.storeId);
    const { d, cfg, input, snapshot, pendencies } = await prepare(
      context,
      data.storeId,
      data.saleId,
      data.options,
    );
    const c = input.client;
    return {
      environment: cfg.settings?.environment ?? "homologacao",
      snapshot: snapshot
        ? {
            ...snapshot,
            consumer: snapshot.consumer
              ? { ...snapshot.consumer, document: d.maskDocument(snapshot.consumer.document) }
              : null,
          }
        : null,
      pendencies,
      client: c
        ? {
            name: c.name,
            documentMasked: d.maskDocument(c.document),
            hasDocument: Boolean(c.document),
            whatsapp: c.whatsapp,
            email: c.email,
          }
        : null,
      channels: { whatsapp: true, email: false },
    };
  });

/** Emite (ou devolve a nota já existente/reconcilia). Bloqueia com qualquer pendência impeditiva. */
export const fiscalEmit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      storeId: uuid,
      saleId: uuid,
      clientToken: uuid,
      options: reviewOptions,
      sendWhatsapp: z.boolean().default(false),
    }),
  )
  .handler(async ({ data, context }) => {
    await canEmit(context.supabase, data.storeId);
    const { d, db, cfg, input, snapshot, pendencies } = await prepare(
      context,
      data.storeId,
      data.saleId,
      data.options,
    );
    const s = cfg.settings;
    const existing = await db
      .from("fiscal_documents")
      .select("id")
      .eq("sale_id", data.saleId)
      .eq("store_id", data.storeId)
      .in("status", d.ACTIVE_FISCAL_STATUSES)
      .maybeSingle();
    const blocking = pendencies.filter((p) => p.blocking);
    if (!existing.data && (blocking.length || !snapshot))
      throw new Error(`Emissão bloqueada: ${blocking.map((p) => p.message).join(" ")}`);
    const provider = existing.data ? null : d.fiscalProvider(s?.provider);
    if (!existing.data && !provider)
      throw new Error("Emissão bloqueada: provedor fiscal não integrado.");
    const start = await db.rpc("fiscal_document_start", {
      _store: data.storeId,
      _sale: data.saleId,
      _actor: context.userId,
      _token: data.clientToken,
      _environment: s?.environment ?? "homologacao",
      _provider: provider?.id ?? "",
      _serie: s?.serie ?? 1,
      _snapshot: snapshot,
      _total: snapshot?.totals.total ?? "0",
      _consumer_name: snapshot?.consumer?.name ?? null,
      _consumer_doc_masked: snapshot?.consumer ? d.maskDocument(snapshot.consumer.document) : null,
    });
    if (start.error) throw dbError("fiscal-emitir", start.error);
    const doc = start.data.document;
    // Nota já existente segue com o provedor em que nasceu (a mesma referência), mesmo que a configuração mude.
    const docProvider = d.fiscalProvider(doc.provider);
    if (!docProvider)
      throw new Error(
        "O provedor desta nota não está mais integrado; não é possível continuar a emissão.",
      );
    const ctx = {
      repo: d.fiscalRepo(db),
      provider: docProvider,
      cred: await d.providerCredentials(db, data.storeId, doc.environment),
      actor: context.userId,
    };
    const result = await d.emitDocument(ctx, doc);
    // Envio: escolhido na revisão (manual) ou automático da loja — automático só em produção.
    const phone = input.client?.whatsapp;
    const auto = doc.environment === "producao" && s?.auto_send_whatsapp === true;
    // Só quando ESTA chamada levou à autorização: repetir o clique numa nota já autorizada não reenvia.
    const justAuthorized = doc.status !== "autorizada" && result.status === "autorizada";
    if (justAuthorized && phone && (data.sendWhatsapp || auto)) {
      await sendNow(
        d,
        db,
        context,
        data.storeId,
        result.id,
        "whatsapp",
        phone,
        crypto.randomUUID(),
        auto && !data.sendWhatsapp,
      ).catch((e) =>
        console.error("[fiscal] envio após autorização", e instanceof Error ? e.message : e),
      );
    }
    return { id: result.id, status: result.status, created: start.data.created as boolean };
  });

export const fiscalRefresh = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: uuid, documentId: uuid }))
  .handler(async ({ data, context }) => {
    await canEmit(context.supabase, data.storeId);
    const d = await deps();
    const db = await d.admin();
    const doc = await d.docForStore(db, data.storeId, data.documentId);
    const provider = d.fiscalProvider(doc.provider);
    if (!provider)
      throw new Error("O provedor desta nota não está mais integrado; não é possível consultar.");
    const ctx = {
      repo: d.fiscalRepo(db),
      provider,
      cred: await d.providerCredentials(db, data.storeId, doc.environment),
      actor: context.userId,
    };
    const r = await d.refreshDocument(ctx, doc, true);
    return { status: r.status };
  });

export const fiscalCancel = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({ storeId: uuid, documentId: uuid, reason: z.string().trim().min(15).max(255) }),
  )
  .handler(async ({ data, context }) => {
    await canCancel(context.supabase, data.storeId);
    const d = await deps();
    const db = await d.admin();
    const before = await d.docForStore(db, data.storeId, data.documentId);
    const provider = d.fiscalProvider(before.provider);
    if (!provider)
      throw new Error(
        "O provedor desta nota não está integrado; o cancelamento precisa ser feito no provedor/Sefaz.",
      );
    const st = await db.rpc("fiscal_cancel_start", {
      _doc: data.documentId,
      _store: data.storeId,
      _actor: context.userId,
      _reason: data.reason,
    });
    if (st.error) throw dbError("fiscal-cancelar", st.error);
    const ctx = {
      repo: d.fiscalRepo(db),
      provider,
      cred: await d.providerCredentials(db, data.storeId, before.environment),
      actor: context.userId,
    };
    const r = await d.cancelDocument(
      ctx,
      await d.docForStore(db, data.storeId, data.documentId),
      data.reason,
    );
    return { status: r.status, cancelStatus: r.cancel_status };
  });

/** Link temporário (5 min) para DANFE/XML, gerado com o cliente do usuário: a política do bucket decide. */
export const fiscalFileUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      storeId: uuid,
      documentId: uuid,
      kind: z.enum(["xml", "danfe"]),
      download: z.boolean(),
    }),
  )
  .handler(async ({ data, context }) => {
    await canView(context.supabase, data.storeId);
    const db = context.supabase as any;
    const doc = await db
      .from("fiscal_documents")
      .select("xml_path,danfe_path,numero,serie")
      .eq("id", data.documentId)
      .eq("store_id", data.storeId)
      .maybeSingle();
    if (doc.error || !doc.data) throw new Error("Nota não encontrada nesta loja.");
    const path = data.kind === "xml" ? doc.data.xml_path : doc.data.danfe_path;
    if (!path)
      throw new Error(
        data.kind === "xml"
          ? "XML autorizado ainda não disponível. Consulte a situação."
          : "DANFE ainda não disponível. Consulte a situação.",
      );
    const name = `nfce-${doc.data.serie ?? 0}-${doc.data.numero ?? "sn"}.${data.kind === "xml" ? "xml" : "pdf"}`;
    const s = await db.storage
      .from("fiscal-docs")
      .createSignedUrl(path, 300, data.download ? { download: name } : {});
    if (s.error) throw dbError("fiscal-arquivo", s.error);
    return { url: s.data.signedUrl as string };
  });

async function sendNow(
  d: any,
  db: any,
  context: any,
  storeId: string,
  docId: string,
  channel: "whatsapp" | "email",
  recipient: string,
  token: string,
  automatic: boolean,
) {
  const doc = await db
    .from("fiscal_documents")
    .select("id,store_id,status,environment,total,sale_id,snapshot")
    .eq("id", docId)
    .eq("store_id", storeId)
    .single();
  if (doc.error) throw dbError("fiscal-envio", doc.error);
  const [settings, store, sale] = await Promise.all([
    db
      .from("fiscal_settings")
      .select("homolog_recipients,whatsapp_template_name,whatsapp_template_lang,trade_name")
      .eq("store_id", storeId)
      .single(),
    db.from("stores").select("name").eq("id", storeId).single(),
    db
      .from("sales")
      .select("receipt_number,clients(name)")
      .eq("id", doc.data.sale_id)
      .eq("store_id", storeId)
      .single(),
  ]);
  const s = settings.data ?? {};
  const base = baseUrl();
  return d.deliverDocument(
    {
      repo: d.deliveryRepo(db),
      email: null,
      makeLink: () => d.createFiscalLink(db, doc.data, context.userId, base),
      whatsapp: (a: any) => d.sendWhatsappToPhone(a),
    },
    {
      doc: {
        id: doc.data.id,
        store_id: storeId,
        status: doc.data.status,
        environment: doc.data.environment,
        total: doc.data.total,
        sale_number: sale.data?.receipt_number ?? null,
      },
      channel,
      recipient,
      clientName: sale.data?.clients?.name ?? null,
      storeName: s.trade_name || store.data?.name || "loja",
      homologRecipients: s.homolog_recipients ?? [],
      template: s.whatsapp_template_name
        ? { name: s.whatsapp_template_name, language: s.whatsapp_template_lang || "pt_BR" }
        : null,
      actor: context.userId,
      token,
      automatic,
    },
  );
}

/** Envio manual ou reenvio do MESMO documento; o destinatário é confirmado na tela. */
export const fiscalSend = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      storeId: uuid,
      documentId: uuid,
      channel: z.enum(["whatsapp", "email"]),
      recipient: z.string().trim().min(5).max(120),
      clientToken: uuid,
    }),
  )
  .handler(async ({ data, context }) => {
    await canEmit(context.supabase, data.storeId);
    const d = await deps();
    const db = await d.admin();
    await d.docForStore(db, data.storeId, data.documentId);
    const r = await sendNow(
      d,
      db,
      context,
      data.storeId,
      data.documentId,
      data.channel,
      data.recipient,
      data.clientToken,
      false,
    );
    return { status: r.status as string };
  });

const DOC_LIST_COLS =
  "id,sale_id,environment,provider,status,serie,numero,chave,protocolo,status_code,status_message,authorized_at,cancel_status,cancel_code,cancel_message,cancelled_at,total,consumer_name,consumer_doc_masked,xml_path,danfe_path,attempts,next_check_at,created_at";

/** Notas da venda com eventos e envios (lidos com o cliente do usuário: a RLS decide). */
export const fiscalSaleDocuments = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: uuid, saleId: uuid }))
  .handler(async ({ data, context }) => {
    await canView(context.supabase, data.storeId);
    const db = context.supabase as any;
    const docs = await db
      .from("fiscal_documents")
      .select(DOC_LIST_COLS)
      .eq("store_id", data.storeId)
      .eq("sale_id", data.saleId)
      .order("created_at", { ascending: false });
    if (docs.error) throw dbError("fiscal-lista", docs.error);
    const ids = (docs.data ?? []).map((d: any) => d.id);
    const [events, deliveries] = ids.length
      ? await Promise.all([
          db
            .from("fiscal_events")
            .select("id,document_id,kind,status_code,message,applied,created_at")
            .eq("store_id", data.storeId)
            .in("document_id", ids)
            .order("created_at", { ascending: false })
            .limit(200),
          db
            .from("fiscal_deliveries")
            .select(
              "id,document_id,channel,recipient_masked,status,error,automatic,created_at,updated_at",
            )
            .eq("store_id", data.storeId)
            .in("document_id", ids)
            .order("created_at", { ascending: false }),
        ])
      : [
          { data: [], error: null },
          { data: [], error: null },
        ];
    if (events.error) throw dbError("fiscal-lista", events.error);
    if (deliveries.error) throw dbError("fiscal-lista", deliveries.error);
    return {
      documents: (docs.data ?? []) as FiscalDocRow[],
      events: (events.data ?? []) as Array<{
        id: number;
        document_id: string;
        kind: string;
        status_code: string | null;
        message: string | null;
        applied: boolean;
        created_at: string;
      }>,
      deliveries: (deliveries.data ?? []) as DeliveryRow[],
    };
  });

export type FiscalDocRow = {
  id: string;
  sale_id: string;
  environment: "homologacao" | "producao";
  provider: string;
  status:
    | "em_validacao"
    | "processando"
    | "aguardando_consulta"
    | "autorizada"
    | "rejeitada"
    | "denegada"
    | "cancelada";
  serie: number | null;
  numero: number | null;
  chave: string | null;
  protocolo: string | null;
  status_code: string | null;
  status_message: string | null;
  authorized_at: string | null;
  cancel_status: "processando" | "rejeitado" | "concluido" | null;
  cancel_code: string | null;
  cancel_message: string | null;
  cancelled_at: string | null;
  total: string;
  consumer_name: string | null;
  consumer_doc_masked: string | null;
  xml_path: string | null;
  danfe_path: string | null;
  attempts: number;
  next_check_at: string | null;
  created_at: string;
};
export type DeliveryRow = {
  id: string;
  document_id: string;
  channel: "whatsapp" | "email";
  recipient_masked: string;
  status: "pendente" | "processando" | "aceito" | "entregue" | "falhou";
  error: string | null;
  automatic: boolean;
  created_at: string;
  updated_at: string;
};

/** Menu "Notas fiscais": filtros aplicados no banco, sempre na loja conferida. */
export const fiscalList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      storeId: uuid,
      status: z
        .enum([
          "todas",
          "em_validacao",
          "processando",
          "aguardando_consulta",
          "autorizada",
          "rejeitada",
          "denegada",
          "cancelada",
        ])
        .default("todas"),
      environment: z.enum(["todos", "homologacao", "producao"]).default("todos"),
      from: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable(),
      to: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable(),
      number: z.number().int().min(1).max(999_999_999).nullable(),
    }),
  )
  .handler(async ({ data, context }) => {
    await canView(context.supabase, data.storeId);
    const db = context.supabase as any;
    let q = db
      .from("fiscal_documents")
      .select(`${DOC_LIST_COLS},sales(receipt_number,clients(name))`)
      .eq("store_id", data.storeId)
      .order("created_at", { ascending: false })
      .limit(300);
    if (data.status !== "todas") q = q.eq("status", data.status);
    if (data.environment !== "todos") q = q.eq("environment", data.environment);
    // Datas no fuso da loja (America/Sao_Paulo, -03:00).
    if (data.from) q = q.gte("created_at", `${data.from}T00:00:00-03:00`);
    if (data.to) q = q.lte("created_at", `${data.to}T23:59:59.999-03:00`);
    if (data.number) q = q.eq("numero", data.number);
    const r = await q;
    if (r.error) throw dbError("fiscal-lista", r.error);
    const docs = (r.data ?? []) as Array<
      FiscalDocRow & {
        sales: { receipt_number: number | null; clients: { name: string | null } | null } | null;
      }
    >;
    const ids = docs.map((d) => d.id);
    const del = ids.length
      ? await db
          .from("fiscal_deliveries")
          .select("document_id,channel,status,created_at")
          .eq("store_id", data.storeId)
          .in("document_id", ids)
          .order("created_at", { ascending: false })
      : { data: [], error: null };
    if (del.error) throw dbError("fiscal-lista", del.error);
    // Situação do envio por canal = a do envio mais recente daquele canal.
    const last: Record<string, Partial<Record<"whatsapp" | "email", DeliveryRow["status"]>>> = {};
    for (const d of (del.data ?? []) as Array<{
      document_id: string;
      channel: "whatsapp" | "email";
      status: DeliveryRow["status"];
    }>) {
      const m = (last[d.document_id] ??= {});
      m[d.channel] ??= d.status;
    }
    return docs.map((d) => ({
      ...d,
      saleNumber: d.sales?.receipt_number ?? null,
      clientName: d.consumer_name ?? d.sales?.clients?.name ?? null,
      delivery: { whatsapp: last[d.id]?.whatsapp ?? null, email: last[d.id]?.email ?? null },
      sales: undefined,
    }));
  });
