import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { publicDbMessage } from "@/lib/public-error";

/**
 * NinjaOne no MDM — funções de servidor, SOMENTE LEITURA.
 * Antes de qualquer chamada à NinjaOne, o banco confere (com a sessão de quem está logado) que a pessoa tem a
 * cortesia do MDM nesta loja (mdm_ninjaone_link_get → mdm_is_complimentary). Credenciais e token nunca saem do servidor.
 */
type Rpc = {
  rpc: (fn: string, a: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};
type Link = { organization_id: number; organization_name: string; linked_at: string } | null;

/** Mensagem que pode ir para a tela (regras do banco e validações próprias). */
class UserError extends Error {}

const store = z.object({ storeId: z.string().uuid() });

async function linkFor(supabase: unknown, storeId: string): Promise<Link> {
  const r = await (supabase as Rpc).rpc("mdm_ninjaone_link_get", { _store_id: storeId });
  if (r.error) throw new UserError(publicDbMessage(r.error));
  return (r.data as Link) ?? null;
}

async function config() {
  const { ninjaConfig } = await import("./ninjaone.server");
  const cfg = ninjaConfig(process.env);
  if (!cfg) throw new UserError("Integração NinjaOne não configurada no servidor (NINJAONE_BASE_URL, NINJAONE_CLIENT_ID e NINJAONE_CLIENT_SECRET).");
  return cfg;
}

/** Erros da NinjaOne já vêm com mensagem segura; qualquer outro vira mensagem genérica (sem detalhes internos). */
async function safe<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const { NinjaError } = await import("./ninjaone.server");
    if (e instanceof NinjaError) throw new Error(e.message);
    if (e instanceof UserError) throw new Error(e.message);
    console.error("[ninjaone] falha inesperada", e instanceof Error ? e.name : typeof e);
    throw new Error("Falha inesperada ao consultar a NinjaOne.");
  }
}

/** Estado: configurado no servidor? Organização vinculada? (Sem chamar a NinjaOne.) */
export const ninjaStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator(store)
  .handler(async ({ data, context }) => {
    const link = await linkFor(context.supabase, data.storeId);
    const { ninjaConfig } = await import("./ninjaone.server");
    let configured = false;
    let configError: string | null = null;
    try {
      configured = ninjaConfig(process.env) !== null;
    } catch (e) {
      configError = e instanceof Error ? e.message : "Configuração inválida.";
    }
    return { configured, configError, link };
  });

/** Valida a conexão (emite o token) e lista as organizações disponíveis para escolha. */
export const ninjaOrganizationsList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(store)
  .handler(async ({ data, context }) =>
    safe(async () => {
      await linkFor(context.supabase, data.storeId); // recusa quem não tem acesso antes de chamar a NinjaOne
      const { ninjaOrganizations } = await import("./ninjaone.server");
      return { organizations: await ninjaOrganizations(await config()) };
    }),
  );

/** Vincula a organização escolhida explicitamente. O servidor confere na API que ela existe antes de gravar. */
export const ninjaLinkOrganization = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(store.extend({ organizationId: z.number().int().positive() }))
  .handler(async ({ data, context }) =>
    safe(async () => {
      await linkFor(context.supabase, data.storeId);
      const { ninjaOrganizations } = await import("./ninjaone.server");
      const org = (await ninjaOrganizations(await config())).find((o) => o.id === data.organizationId);
      if (!org) throw new UserError("Organização não encontrada na NinjaOne para estas credenciais.");
      const r = await (context.supabase as unknown as Rpc).rpc("mdm_ninjaone_link_set", {
        _store_id: data.storeId,
        _organization_id: org.id,
        _organization_name: org.name,
      });
      if (r.error) throw new UserError(publicDbMessage(r.error));
      return { organization_id: org.id, organization_name: org.name };
    }),
  );

/** Dispositivos reais da organização vinculada (somente leitura). */
export const ninjaDevicesList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(store)
  .handler(async ({ data, context }) =>
    safe(async () => {
      const link = await linkFor(context.supabase, data.storeId);
      if (!link) throw new UserError("Vincule uma organização da NinjaOne antes de consultar os dispositivos.");
      const { ninjaOrganizationDevices } = await import("./ninjaone.server");
      const devices = await ninjaOrganizationDevices(await config(), Number(link.organization_id));
      return { organization: link, devices, fetchedAt: new Date().toISOString() };
    }),
  );

/** Políticas iOS da NinjaOne, para escolher onde as restrições da loja serão aplicadas. */
export const ninjaPoliciesList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(store)
  .handler(async ({ data, context }) =>
    safe(async () => {
      if (!(await linkFor(context.supabase, data.storeId))) throw new UserError("Vincule uma organização da NinjaOne antes de escolher a política.");
      const { ninjaIosPolicies } = await import("./ninjaone.server");
      return { policies: await ninjaIosPolicies(await config()) };
    }),
  );

/** Grava a política escolhida. O servidor confere na API que ela existe e é de iPhone. Nada é alterado na NinjaOne. */
export const ninjaLinkPolicy = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(store.extend({ policyId: z.number().int().positive() }))
  .handler(async ({ data, context }) =>
    safe(async () => {
      if (!(await linkFor(context.supabase, data.storeId))) throw new UserError("Vincule uma organização da NinjaOne antes de escolher a política.");
      const { ninjaIosPolicies } = await import("./ninjaone.server");
      const policy = (await ninjaIosPolicies(await config())).find((p) => p.id === data.policyId);
      if (!policy) throw new UserError("Política de iPhone não encontrada na NinjaOne para estas credenciais.");
      const r = await (context.supabase as unknown as Rpc).rpc("mdm_restrictions_set_policy", {
        _store_id: data.storeId,
        _policy_id: policy.id,
        _policy_name: policy.name,
      });
      if (r.error) throw new UserError(publicDbMessage(r.error));
      return policy;
    }),
  );
