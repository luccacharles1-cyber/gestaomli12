// Envio pelo WhatsApp oficial (Meta Cloud API) — SOMENTE SERVIDOR. Compartilhado pelo Atendimento
// (whatsapp.functions.ts) e pelo envio da nota fiscal: mesma conexão da loja, mesma tabela messages e os mesmos
// estados (pending → accepted → sent/delivered/read | failed | unknown, recalculados por wa_apply_statuses).
import { dbError } from "@/lib/public-error";
import { ATTENTION_MESSAGE, canSend } from "./whatsapp-health";

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function deps() {
  const [{ supabaseAdmin }, g] = await Promise.all([
    import("@/integrations/supabase/client.server"),
    import("./whatsapp-gateway.server"),
  ]);
  return { admin: supabaseAdmin as any, ...g };
}

/** Conexão da loja: número e conta da Meta usados em envios e modelos. */
export async function storeTarget(admin: any, storeId: string) {
  const c = await admin
    .from("whatsapp_connections")
    .select("id,phone_number_id,details,status")
    .eq("store_id", storeId)
    .maybeSingle();
  if (!c.data) throw new Error("WhatsApp não conectado nesta loja.");
  const waba = (c.data.details as Record<string, unknown> | null)?.["business_account_id"];
  return {
    connection: c.data,
    target: {
      phoneNumberId: String(c.data.phone_number_id),
      businessAccountId: typeof waba === "string" ? waba : undefined,
    },
  };
}

/** Envios só com a conexão validada; desconectada, restrita ou aguardando verificação, nada sai. */
export function assertCanSend(status: string | null | undefined) {
  if (!canSend(status)) throw new Error(ATTENTION_MESSAGE);
}

export async function dispatch(
  admin: any,
  gw: any,
  metaError: any,
  msgId: string,
  payload: Record<string, unknown>,
  target: { phoneNumberId: string },
) {
  let r;
  // Sempre pelo número vinculado à loja da mensagem.
  try {
    r = await gw("/messages", { method: "POST", body: JSON.stringify(payload) }, target);
  } catch (e) {
    // Network failure: Meta may or may not have accepted it; never resend silently.
    await admin
      .from("messages")
      .update({ status: "unknown", error: `Sem resposta da Meta: ${(e as Error).message}` })
      .eq("id", msgId);
    return;
  }
  if (!r.ok) {
    await admin
      .from("messages")
      .update({ status: "failed", error: metaError(r), failed_at: new Date().toISOString() })
      .eq("id", msgId);
    return;
  }
  const waId = r.json?.["messages"]?.[0]?.id;
  await admin
    .from("messages")
    .update({ status: "accepted", wa_message_id: waId, error: null })
    .eq("id", msgId);
  if (waId) await admin.rpc("wa_apply_statuses", { _wa_id: waId });
}

export async function buildPayload(admin: any, row: any, to: string) {
  if (row.type === "template")
    return {
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: row.media_mime ? JSON.parse(row.media_mime) : { name: row.template_name },
    };
  if (row.type === "image") {
    const s = await admin.storage.from("whatsapp-media").createSignedUrl(row.media_path, 3600);
    if (s.error) throw dbError("whatsapp", s.error);
    return {
      messaging_product: "whatsapp",
      to,
      type: "image",
      image: { link: s.data.signedUrl, ...(row.body ? { caption: row.body } : {}) },
    };
  }
  return { messaging_product: "whatsapp", to, type: "text", text: { body: row.body } };
}

/**
 * Envia para um telefone (abre/acha a conversa da loja por wa_conversation_for). Dentro da janela de 24 h da Meta vai
 * texto; fora dela só com modelo aprovado (template). Idempotente por clientToken. Devolve o id e o estado da mensagem.
 */
export async function sendWhatsappToPhone(a: {
  storeId: string;
  phone: string;
  name: string | null;
  text: string;
  template: { name: string; language: string; params: string[] } | null;
  clientToken: string;
  userId: string | null;
}): Promise<{ messageId: string; status: string }> {
  const { admin, gw, metaError } = await deps();
  const { connection, target } = await storeTarget(admin, a.storeId);
  const existing = await admin
    .from("messages")
    .select("id,status")
    .eq("store_id", a.storeId)
    .eq("client_token", a.clientToken)
    .maybeSingle();
  if (existing.data) return { messageId: existing.data.id, status: existing.data.status };
  assertCanSend(connection.status);
  const convId = await admin.rpc("wa_conversation_for", {
    _store: a.storeId,
    _phone: a.phone,
    _name: a.name,
  });
  if (convId.error || !convId.data) throw dbError("whatsapp-send", convId.error);
  const conv = await admin
    .from("conversations")
    .select("id,phone,last_inbound_at")
    .eq("id", convId.data)
    .single();
  if (conv.error) throw dbError("whatsapp-send", conv.error);
  const open =
    conv.data.last_inbound_at &&
    Date.now() - new Date(conv.data.last_inbound_at).getTime() < 86_400_000;
  if (!open && !a.template)
    throw new Error(
      "Fora da janela de 24 horas do WhatsApp: configure um modelo aprovado pela Meta em Configurações > Fiscal.",
    );
  const id = crypto.randomUUID();
  const row: Record<string, unknown> = {
    id,
    store_id: a.storeId,
    conversation_id: conv.data.id,
    direction: "out",
    client_token: a.clientToken,
    sent_by: a.userId,
    phone_number_id: target.phoneNumberId,
    status: "pending",
  };
  if (open) Object.assign(row, { type: "text", body: a.text });
  else {
    const t = a.template!;
    const tpl = {
      name: t.name,
      language: { code: t.language },
      ...(t.params.length
        ? {
            components: [
              { type: "body", parameters: t.params.map((x) => ({ type: "text", text: x })) },
            ],
          }
        : {}),
    };
    Object.assign(row, {
      type: "template",
      template_name: t.name,
      body: a.text,
      media_mime: JSON.stringify(tpl),
    });
  }
  const ins = await admin.from("messages").insert(row);
  if (ins.error) throw dbError("whatsapp-send", ins.error);
  await admin
    .from("conversations")
    .update({
      last_message_at: new Date().toISOString(),
      last_message_preview: a.text.slice(0, 120),
    })
    .eq("id", conv.data.id);
  const stored = await admin.from("messages").select("*").eq("id", id).single();
  await dispatch(
    admin,
    gw,
    metaError,
    id,
    await buildPayload(admin, stored.data, conv.data.phone),
    target,
  );
  const after = await admin.from("messages").select("status").eq("id", id).single();
  return { messageId: id, status: String(after.data?.status ?? "pending") };
}
