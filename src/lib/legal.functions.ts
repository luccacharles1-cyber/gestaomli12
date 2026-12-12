import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { clientIpFrom, readSignupDeclaration, signupCovers, type PendingItem } from "./legal";

/**
 * Aceite eletrônico e consentimentos. Gravam só pelo servidor (service role), porque o IP e o navegador
 * têm de vir da requisição e não do cliente. O usuário é sempre o do token (context.userId); o banco
 * (`legal_record_acceptances`) recusa versões que não são as vigentes e aceites incompletos.
 */
async function admin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function requestEvidence() {
  const { getRequest } = await import("@tanstack/react-start/server");
  const req = getRequest();
  return {
    ip: req?.headers ? clientIpFrom(req.headers) : null,
    userAgent: req?.headers?.get("user-agent")?.slice(0, 500) ?? null,
  };
}

function dbError(e: { message?: string } | null | undefined): Error {
  return new Error(e?.message || "Não foi possível registrar. Tente novamente.");
}

const item = z.object({ version_id: z.string().uuid(), store_id: z.string().uuid().nullable() });

/** Aceite pela tela de atualização ou pela Central de Privacidade. */
export const legalAccept = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ items: z.array(item).min(1).max(100), method: z.enum(["atualizacao", "central"]) }))
  .handler(async ({ data, context }) => {
    const db = await admin();
    const ev = await requestEvidence();
    const r = await db.rpc("legal_record_acceptances", {
      _user: context.userId,
      _items: data.items,
      _method: data.method,
      _ip: ev.ip,
      _user_agent: ev.userAgent,
    });
    if (r.error) throw dbError(r.error);
    return { recorded: Number(r.data ?? 0) };
  });

/**
 * Primeiro acesso depois do cadastro: as caixas foram marcadas no formulário (antes da confirmação do
 * e-mail) e ficaram na declaração da conta. Só vale se cobrir todas as pendências atuais da conta;
 * senão a tela de aceite é mostrada normalmente.
 */
export const legalCompleteSignup = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = await admin();
    const u = await db.auth.admin.getUserById(context.userId);
    if (u.error || !u.data?.user) return { recorded: 0 };
    const meta = (u.data.user.user_metadata ?? {}) as Record<string, unknown>;
    const decl = readSignupDeclaration(meta);
    if (!decl || decl.done) return { recorded: 0 };
    const age = Date.now() - Date.parse(decl.declared_at);
    if (age < -5 * 60_000 || age > 30 * 24 * 3600_000) return { recorded: 0 };

    const ev = await requestEvidence();
    let recorded = 0;
    const p = await db.rpc("legal_pending_for", { _user: context.userId });
    if (p.error) throw dbError(p.error);
    const pending = ((p.data ?? []) as PendingItem[]).filter((x) => x.store_id === null);
    if (signupCovers(pending, decl.versions)) {
      const r = await db.rpc("legal_record_acceptances", {
        _user: context.userId,
        _items: pending.map((x) => ({ version_id: x.version_id, store_id: null })),
        _method: "cadastro",
        _ip: ev.ip,
        _user_agent: ev.userAgent,
        _declared_at: decl.declared_at,
      });
      if (r.error) throw dbError(r.error);
      recorded = Number(r.data ?? 0);
    }
    for (const purposeId of decl.consents) {
      // Finalidade desativada ou inexistente: o banco recusa e seguimos sem consentimento.
      await db.rpc("legal_record_consent", { _user: context.userId, _purpose_id: purposeId, _granted: true, _ip: ev.ip, _user_agent: ev.userAgent });
    }
    await db.auth.admin.updateUserById(context.userId, { user_metadata: { ...meta, legal_signup: { ...decl, done: true } } });
    return { recorded };
  });

/** Concede ou revoga um consentimento opcional (cada mudança vira um registro imutável). */
export const legalSetConsent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ purposeId: z.string().uuid(), granted: z.boolean() }))
  .handler(async ({ data, context }) => {
    const db = await admin();
    const ev = await requestEvidence();
    const r = await db.rpc("legal_record_consent", {
      _user: context.userId,
      _purpose_id: data.purposeId,
      _granted: data.granted,
      _ip: ev.ip,
      _user_agent: ev.userAgent,
    });
    if (r.error) throw dbError(r.error);
    return { ok: true };
  });
