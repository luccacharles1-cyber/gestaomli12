// Verificação / vínculo / reconexão do número do WhatsApp da loja — SOMENTE SERVIDOR. Chamada pela server fn
// connectWhatsapp depois de conferir que o usuário é o dono da loja.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { dbError } from "@/lib/public-error";
import { classifyValidation, NEXT_STEP, type ConnectionStatus } from "./whatsapp-health";
import type { TokenReport } from "./whatsapp-gateway.server";

type GraphResponse = {
  ok: boolean;
  status: number;
  json: Record<string, any> | null;
  text: string;
};
export type ConnectionDeps = {
  admin: any;
  gw: (
    path: string,
    init?: RequestInit,
    target?: { phoneNumberId?: string },
  ) => Promise<GraphResponse>;
  metaError: (r: GraphResponse) => string;
  inspectToken: () => Promise<TokenReport>;
  now?: () => number;
};
export type VerifyResult = {
  status: ConnectionStatus | null;
  outcome: "ok" | "falha" | "evento_novo" | "inconclusivo" | "nao_vinculado";
  message: string;
  warnings?: string[];
  nextStep: string;
};

const PHONE_FIELDS =
  "display_phone_number,verified_name,quality_rating,is_on_biz_app,platform_type,code_verification_status,name_status,account_mode";
const graphCode = (r: { json: Record<string, any> | null }) => {
  const c = r.json?.["error"]?.["code"];
  return typeof c === "number" ? c : null;
};

/**
 * Lê a Meta no servidor: validade do token (debug_token), acesso à conta e ao número, leitura do número e
 * health_status. O estado só vira "conectado" com essa leitura — nunca por clique, popup ou token salvo — e um aviso
 * da Meta que chegue durante a verificação prevalece. Não registra, desregistra nem migra números.
 */
export async function verifyStoreConnection(
  { admin, gw, metaError, inspectToken, now = Date.now }: ConnectionDeps,
  data: { storeId: string; phoneNumberId?: string | undefined },
): Promise<VerifyResult> {
  const current = await admin
    .from("whatsapp_connections")
    .select("id,phone_number_id")
    .eq("store_id", data.storeId)
    .maybeSingle();
  if (current.error) throw dbError("whatsapp", current.error);
  const pnid =
    data.phoneNumberId ?? current.data?.phone_number_id ?? process.env["WHATSAPP_PHONE_NUMBER_ID"];
  if (!pnid) throw new Error("Escolha o número do WhatsApp que será usado nesta loja.");
  const taken = await admin
    .from("whatsapp_connections")
    .select("store_id")
    .eq("phone_number_id", pnid)
    .maybeSingle();
  if (taken.data && taken.data.store_id !== data.storeId)
    throw new Error("Este número já está vinculado a outra loja.");
  // Margem para diferença de relógio com o banco: um aviso da Meta perto do início também obriga a verificar de novo.
  const started = new Date(now() - 30_000).toISOString();

  let report, phone, health;
  try {
    report = await inspectToken();
    const owner = report.accounts.find((a) => a.numbers.some((n) => n.id === pnid));
    phone =
      report.valid && owner
        ? await gw(`/phone_number?fields=${PHONE_FIELDS}`, {}, { phoneNumberId: pnid })
        : null;
    health = phone?.ok
      ? await gw("/phone_number?fields=health_status", {}, { phoneNumberId: pnid })
      : null;
  } catch {
    throw new Error("A Meta não respondeu. Nada foi alterado; tente verificar de novo.");
  }
  const owner = report.accounts.find((a) => a.numbers.some((n) => n.id === pnid));
  const result = classifyValidation({
    tokenValid: report.valid,
    reachable: Boolean(owner),
    phone:
      phone?.ok && phone.json?.["id"]
        ? { ok: true, json: phone.json }
        : {
            ok: false,
            code: phone ? graphCode(phone) : null,
            message: phone ? metaError(phone) : "",
          },
    health: (health?.ok ? health.json?.["health_status"] : null) ?? null,
  });
  const technical = {
    message: result.message,
    warnings: result.warnings,
    codes: result.codes,
    phone_number_id: pnid,
  };

  // Identidade do número só é atualizada com uma leitura bem-sucedida.
  if (phone?.ok && phone.json?.["id"] && owner) {
    const j: Record<string, any> = {
      ...phone.json,
      business_account_id: owner.wabaId,
      app_subscribed: owner.appSubscribed,
    };
    const identity = {
      phone_number_id: String(j["id"]),
      display_phone: j["display_phone_number"],
      verified_name: j["verified_name"],
      mode: j["account_mode"] === "LIVE" ? "producao" : "teste",
      details: j,
    };
    if (current.data) {
      const up = await admin
        .from("whatsapp_connections")
        .update(identity)
        .eq("id", current.data.id);
      if (up.error) throw dbError("whatsapp", up.error);
    } else if (result.status === "conectado") {
      // Vínculo novo nasce aguardando verificação; o resultado abaixo decide o estado.
      const ins = await admin
        .from("whatsapp_connections")
        .insert({ store_id: data.storeId, ...identity, status: "revalidar" });
      if (ins.error) throw dbError("whatsapp", ins.error);
    }
  }
  const linked = Boolean(current.data) || (result.status === "conectado" && phone?.ok);
  if (!linked)
    return {
      status: null,
      outcome: "nao_vinculado",
      message: result.message,
      nextStep: result.status ? NEXT_STEP[result.status] : "",
    };
  if (!result.status)
    return { status: null, outcome: "inconclusivo", message: result.message, nextStep: "" };

  const set = await admin.rpc("wa_connection_set_validation", {
    _store: data.storeId,
    _status: result.status,
    _started: started,
    _result: technical,
  });
  if (set.error) throw dbError("whatsapp", set.error);
  if (set.data === "evento_novo")
    return {
      status: null,
      outcome: "evento_novo",
      message:
        "Chegou um aviso novo da Meta durante a verificação. Verifique de novo em instantes.",
      nextStep: "",
    };
  if (result.status === "conectado") {
    // Eventos guardados antes do vínculo (mensagens de um número ainda sem loja) são processados agora.
    const pend = await admin
      .from("whatsapp_webhook_events")
      .select("delivery_id")
      .is("processed_at", null)
      .limit(50);
    for (const e of pend.data ?? [])
      await admin.rpc("wa_process_event", { _delivery_id: e.delivery_id });
  }
  return {
    status: result.status,
    outcome: result.status === "conectado" ? "ok" : "falha",
    message: result.message,
    warnings: result.warnings,
    nextStep: NEXT_STEP[result.status],
  };
}
