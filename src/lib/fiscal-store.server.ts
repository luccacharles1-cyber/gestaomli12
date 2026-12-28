// Ponte do módulo fiscal com o banco e o cofre (SOMENTE SERVIDOR). Usa o cliente admin (service_role) só DEPOIS de a
// server function conferir a permissão do usuário; todas as consultas filtram por store_id.
import { createHash, randomBytes } from "node:crypto";
import type {
  FiscalEnvironment,
  FiscalRule,
  ItemKind,
  SaleInput,
  StoredCredentialStatus,
  StoredFiscalSettings,
} from "./fiscal";
import type { ProviderCredentials } from "./fiscal-provider.server";
import type { FiscalDoc, FiscalRepo } from "./fiscal-service.server";
import type { DeliveryRepo } from "./fiscal-delivery.server";
import { secretBox } from "./secret-box.server";
import { dbError } from "./public-error";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Db = any;

export const fiscalBox = secretBox(
  "FISCAL_ENCRYPTION_KEY",
  "O módulo fiscal ainda não foi configurado no servidor (FISCAL_ENCRYPTION_KEY, com 32 caracteres ou mais).",
  "Não foi possível abrir a credencial fiscal. Cadastre-a de novo.",
);
/** O ambiente também entra como dado autenticado: credencial de homologação não abre em produção. */
const aad = (storeId: string, env: FiscalEnvironment) => `${storeId}:${env}`;
export const sealFiscal = (text: string, storeId: string, env: FiscalEnvironment) =>
  fiscalBox.encrypt(text, aad(storeId, env));
export const openFiscal = (enc: string, storeId: string, env: FiscalEnvironment) =>
  fiscalBox.decrypt(enc, aad(storeId, env));

export async function admin(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as Db;
}

export async function loadFiscalConfig(db: Db, storeId: string) {
  const [s, cs, rules, acc] = await Promise.all([
    db.from("fiscal_settings").select("*").eq("store_id", storeId).maybeSingle(),
    db.from("fiscal_credential_status").select("*").eq("store_id", storeId),
    db.from("fiscal_item_rules").select("*").eq("store_id", storeId),
    db.from("accessory_fiscal").select("*").eq("store_id", storeId),
  ]);
  for (const r of [s, cs, rules, acc]) if (r.error) throw dbError("fiscal-config", r.error);
  const settings = (s.data ?? null) as StoredFiscalSettings | null;
  const statusByEnv = Object.fromEntries(
    (cs.data ?? []).map((r: any) => [r.environment, r]),
  ) as Partial<Record<FiscalEnvironment, StoredCredentialStatus>>;
  const ruleByKind = Object.fromEntries((rules.data ?? []).map((r: any) => [r.kind, r])) as Partial<
    Record<ItemKind, FiscalRule>
  >;
  const accessoryRules = Object.fromEntries(
    (acc.data ?? []).map((r: any) => [r.accessory_id, r]),
  ) as Record<string, FiscalRule>;
  return { settings, statusByEnv, ruleByKind, accessoryRules };
}

/** Venda lida com o cliente DO USUÁRIO (RLS): sem acesso à venda, não há nota. */
export async function loadSaleInput(
  userDb: Db,
  storeId: string,
  saleId: string,
): Promise<SaleInput> {
  const [s, items, prods, pays] = await Promise.all([
    userDb
      .from("sales")
      .select(
        "id,status,receipt_number,items_total,discount,trade_in_value,total,created_at,client_id,clients(id,name,document,whatsapp,email)",
      )
      .eq("id", saleId)
      .eq("store_id", storeId)
      .maybeSingle(),
    userDb
      .from("sale_items")
      .select("id,device_id,price,devices(model,storage,color,condition,imei1,imei2,serial_number)")
      .eq("sale_id", saleId)
      .eq("store_id", storeId),
    userDb
      .from("sale_product_items")
      .select("id,accessory_id,name,quantity,unit_price,subtotal,accessories(sku)")
      .eq("sale_id", saleId)
      .eq("store_id", storeId),
    userDb
      .from("sale_payments")
      .select("method,amount,installments")
      .eq("sale_id", saleId)
      .eq("store_id", storeId),
  ]);
  for (const r of [s, items, prods, pays]) if (r.error) throw dbError("fiscal-venda", r.error);
  if (!s.data) throw new Error("Venda não encontrada nesta loja.");
  return {
    sale: s.data,
    devices: (items.data ?? []).map((i: any) => ({
      id: i.id,
      device_id: i.device_id,
      price: i.price,
      ...i.devices,
    })),
    products: (prods.data ?? []).map((p: any) => ({
      id: p.id,
      accessory_id: p.accessory_id,
      name: p.name,
      sku: p.accessories?.sku ?? null,
      quantity: p.quantity,
      unit_price: p.unit_price,
      subtotal: p.subtotal,
    })),
    payments: pays.data ?? [],
    client: s.data.clients ?? null,
  };
}

export async function providerCredentials(
  db: Db,
  storeId: string,
  env: FiscalEnvironment,
): Promise<ProviderCredentials> {
  const r = await db
    .from("fiscal_credentials")
    .select("*")
    .eq("store_id", storeId)
    .eq("environment", env)
    .maybeSingle();
  if (r.error) throw dbError("fiscal-cred", r.error);
  const c = r.data;
  const st = await db
    .from("fiscal_credential_status")
    .select("csc_id")
    .eq("store_id", storeId)
    .eq("environment", env)
    .maybeSingle();
  const open = (v: string | null) => (v ? openFiscal(v, storeId, env) : null);
  const pfx = open(c?.certificate_enc ?? null);
  const csc = open(c?.csc_enc ?? null);
  return {
    environment: env,
    token: open(c?.token_enc ?? null),
    certificate: pfx
      ? { pfxBase64: pfx, password: open(c?.certificate_password_enc ?? null) ?? "" }
      : null,
    csc: csc && st.data?.csc_id ? { id: String(st.data.csc_id), value: csc } : null,
  };
}

const DOC_COLS =
  "id,store_id,sale_id,status,environment,provider,snapshot,attempts,next_check_at,last_checked_at,authorized_at,cancel_status,xml_path,danfe_path,total";

export function fiscalRepo(db: Db): FiscalRepo {
  return {
    async apply(docId, status, fields, kind, eventKey, event) {
      const r = await db.rpc("fiscal_document_apply", {
        _doc: docId,
        _status: status,
        _fields: fields,
        _event_kind: kind,
        _event_key: eventKey,
        _event: event,
      });
      if (r.error) throw dbError("fiscal-apply", r.error);
      return r.data;
    },
    async get(docId) {
      const r = await db.from("fiscal_documents").select(DOC_COLS).eq("id", docId).single();
      if (r.error) throw dbError("fiscal-get", r.error);
      return r.data as FiscalDoc;
    },
    async saveFile(doc, kind, f) {
      const path = `${doc.store_id}/${doc.id}/${kind === "xml" ? "nfce.xml" : "danfe.pdf"}`;
      const up = await db.storage
        .from("fiscal-docs")
        .upload(path, f.bytes, { contentType: f.mime, upsert: true });
      if (up.error) throw dbError("fiscal-arquivo", up.error);
      return path;
    },
  };
}
export async function docForStore(
  db: Db,
  storeId: string,
  docId: string,
): Promise<FiscalDoc & { total: string }> {
  const r = await db
    .from("fiscal_documents")
    .select(DOC_COLS)
    .eq("id", docId)
    .eq("store_id", storeId)
    .maybeSingle();
  if (r.error) throw dbError("fiscal-get", r.error);
  if (!r.data) throw new Error("Nota não encontrada nesta loja.");
  return r.data;
}

export function deliveryRepo(db: Db): DeliveryRepo {
  return {
    async start(a) {
      const r = await db.rpc("fiscal_delivery_start", {
        _doc: a.docId,
        _store: a.storeId,
        _actor: a.actor,
        _channel: a.channel,
        _recipient_masked: a.masked,
        _token: a.token,
        _automatic: a.automatic,
      });
      if (r.error) throw dbError("fiscal-envio", r.error);
      return { created: r.data.created, delivery: r.data.delivery };
    },
    async apply(id, status, messageId, providerMessageId, error) {
      const r = await db.rpc("fiscal_delivery_apply", {
        _delivery: id,
        _status: status,
        _message_id: messageId,
        _provider_message_id: providerMessageId,
        _error: error,
      });
      if (r.error) throw dbError("fiscal-envio", r.error);
      return r.data;
    },
  };
}

export const LINK_DAYS = 30;
export const hashLinkToken = (t: string) => createHash("sha256").update(t).digest("hex");
/** Link seguro para o cliente: token aleatório de 256 bits, só o hash no banco, validade de 30 dias. */
export async function createFiscalLink(
  db: Db,
  doc: { id: string; store_id: string },
  actor: string | null,
  baseUrl: string,
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + LINK_DAYS * 86_400_000).toISOString();
  const r = await db.from("fiscal_links").insert({
    token_hash: hashLinkToken(token),
    document_id: doc.id,
    store_id: doc.store_id,
    expires_at: expires,
    created_by: actor,
  });
  if (r.error) throw dbError("fiscal-link", r.error);
  return `${baseUrl.replace(/\/+$/, "")}/api/public/nfce/${token}`;
}
