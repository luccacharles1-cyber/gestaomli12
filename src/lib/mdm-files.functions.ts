import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { CLIENT_FILES_BUCKET } from "./mdm-files";

// Documentos do cliente (0060). Quem decide é o banco, com o cliente do próprio usuário; a chave de servidor
// só entra depois da autorização, para gerar o link temporário ou apagar o arquivo.
type Rpc = (
  fn: string,
  args: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
const caller =
  (supabase: unknown): Rpc =>
  (fn, args) =>
    (supabase as { rpc: Rpc }).rpc(fn, args);
async function bucket() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin.storage.from(CLIENT_FILES_BUCKET);
}
const fileId = z.object({ id: z.string().uuid() });

export const attachClientFile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      path: z.string().max(200),
      kind: z.enum(["documento", "selfie_documento", "comprovante_bancario"]),
      month: z
        .string()
        .regex(/^\d{4}-\d{2}-01$/)
        .nullable(),
      filename: z.string().max(300),
    }),
  )
  .handler(async ({ data, context }) => {
    const rpc = caller(context.supabase);
    const r = await rpc("mdm_client_file_attach", {
      _path: data.path,
      _kind: data.kind,
      _ref_month: data.month,
      _filename: data.filename,
    });
    if (r.error) {
      // Não deixa documento pessoal perdido no Storage quando o registro é recusado.
      const orphan = await rpc("mdm_client_file_can_discard", { _path: data.path });
      if (orphan.data === true) await (await bucket()).remove([data.path]);
      throw new Error(r.error.message);
    }
    return { id: r.data as string };
  });

/** Link de 2 minutos; cada abertura fica no histórico do cliente. */
export const openClientFile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(fileId)
  .handler(async ({ data, context }) => {
    const r = await caller(context.supabase)("mdm_client_file_authorize", {
      _file_id: data.id,
      _purpose: "abrir",
    });
    if (r.error) throw new Error(r.error.message);
    const f = r.data as { path: string; mime: string };
    const s = await (await bucket()).createSignedUrl(f.path, 120);
    if (s.error) throw new Error("Não foi possível abrir o documento.");
    return { url: s.data.signedUrl, mime: f.mime };
  });

export const deleteClientFile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(fileId)
  .handler(async ({ data, context }) => {
    const rpc = caller(context.supabase);
    const r = await rpc("mdm_client_file_authorize", { _file_id: data.id, _purpose: "excluir" });
    if (r.error) throw new Error(r.error.message);
    const gone = await (await bucket()).remove([(r.data as { path: string }).path]);
    if (gone.error) throw new Error("Não foi possível apagar o arquivo. Tente de novo.");
    const d = await rpc("mdm_client_file_delete", { _file_id: data.id });
    if (d.error) throw new Error(d.error.message);
    return { ok: true };
  });
