import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { dbError } from "@/lib/public-error";
import { isValidImei } from "@/lib/imei";
import { linkedStore, stockQueryEnabled } from "@/lib/mercado-phone.functions";
import { fromMercadoPhone, fromProviderProperties, fromSameTac, type AutofillData, type AutofillResult } from "@/lib/imei-autofill";

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Dados do aparelho pelo IMEI para o "Cadastrar aparelho". Ordem: já cadastrado na loja → estoque do Mercado Phone
 * (só a loja ligada) → serviço externo (pago, com cache e limite diário no banco) → modelo de outro aparelho com o mesmo TAC.
 * Não grava nada no estoque.
 */
export const deviceByImei = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ storeId: z.string().uuid(), imei: z.string().refine(isValidImei, "IMEI inválido.") }))
  .handler(async ({ data, context }): Promise<AutofillResult> => {
    const db = context.supabase as any;
    const { storeId, imei } = data;
    const perm = await db.rpc("has_store_permission", { _store_id: storeId, _perm: "manage_inventory" });
    if (perm.error || perm.data !== true) throw new Error("Sem permissão para cadastrar aparelhos.");

    const known = await db.from("device_imeis").select("device_id").eq("store_id", storeId).eq("imei", imei).maybeSingle();
    if (known.error) throw dbError("imei-autofill", known.error);
    if (known.data) return { origem: "cadastrado", data: {}, aviso: "Este IMEI já está cadastrado em outro aparelho da loja." };

    if (process.env["MERCADO_PHONE_API_KEY"] && process.env["MERCADO_PHONE_STORE_ID"] === storeId && (await stockQueryEnabled(db, storeId))) {
      const { mpGet } = await import("./mercado-phone.server");
      const r = await mpGet<{ items?: Record<string, unknown>[] }>("/api/v1/inventory", { page: 1, limit: 5, imei }, linkedStore(storeId));
      const found = r.ok ? fromMercadoPhone(imei, r.data.items ?? []) : null;
      if (found) return { origem: "mercado_phone", data: found, aviso: null };
    }

    let aviso: string | null = null;
    const { imeiProviderReady, checkImei } = await import("./imei-provider.server");
    if (imeiProviderReady()) {
      const begin = await db.rpc("imei_lookup_begin", { _store_id: storeId, _imei: imei });
      if (begin.error) {
        console.error("[imei-autofill]", begin.error.code ?? "", begin.error.message ?? "");
        aviso = "Consulta do IMEI indisponível agora. Preencha à mão.";
      } else if (begin.data.state === "pronto") {
        const cached = begin.data.result as AutofillData;
        if (Object.keys(cached).length) return { origem: "consulta", data: cached, aviso: null };
        aviso = "A consulta não encontrou os dados deste IMEI.";
      } else if (begin.data.state === "limite") aviso = "Limite diário de consultas de IMEI da loja atingido. Preencha à mão.";
      else if (begin.data.state === "em_andamento") aviso = "A consulta deste IMEI ainda está em andamento. Tente de novo em um minuto.";
      else {
        const r = await checkImei(imei, begin.data.check_id ?? null);
        const result = r.kind === "ok" ? fromProviderProperties(imei, r.properties) : {};
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const status = r.kind === "ok" || r.kind === "sem_dados" ? "pronto" : r.kind;
        const fin = await (supabaseAdmin as any).rpc("imei_lookup_finish", { _store_id: storeId, _imei: imei, _status: status, _check_id: r.checkId, _result: result });
        if (fin.error) console.error("[imei-autofill]", fin.error.code ?? "", fin.error.message ?? "");
        if (Object.keys(result).length) return { origem: "consulta", data: result, aviso: null };
        aviso = r.kind === "erro" ? "Consulta do IMEI indisponível agora. Preencha à mão."
          : r.kind === "pendente" ? "A consulta deste IMEI está demorando. Tente de novo em um minuto."
          : "A consulta não encontrou os dados deste IMEI.";
      }
    }

    const tac = imei.slice(0, 8);
    const same = await db.from("devices").select("model, category, brand").eq("store_id", storeId).gte("imei1", `${tac}0000000`).lte("imei1", `${tac}9999999`).order("created_at", { ascending: false }).limit(50);
    const byTac = same.error ? null : fromSameTac(same.data ?? []);
    return byTac ? { origem: "modelo", data: byTac, aviso } : { origem: "nada", data: {}, aviso };
  });
