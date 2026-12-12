// Leituras da Central Jurídica pelo navegador (RLS decide o que cada um vê).
// As tabelas da migração 0051 ainda não estão nos tipos gerados; por isso o cliente sem tipo.
import { supabase } from "@/integrations/supabase/client";
import type { CompanySettings, LegalDocument, LegalVersion, PendingItem } from "./legal";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const legalDb = supabase as any;

/** Erro de "função/tabela inexistente": a migração 0051 ainda não foi aplicada neste banco. */
export function isMissingSchema(e: unknown): boolean {
  const code = (e as { code?: string } | null)?.code;
  return code === "PGRST202" || code === "PGRST205" || code === "42883" || code === "42P01";
}

function check<T>(r: { data: T; error: unknown }): T {
  if (r.error) throw r.error;
  return r.data;
}

export async function fetchMyPending(): Promise<PendingItem[]> {
  const r = await legalDb.rpc("legal_my_pending");
  if (r.error && isMissingSchema(r.error)) return [];
  return (check(r) ?? []) as PendingItem[];
}

/** Documentos com versão publicada (ou todos, para o administrador). */
export async function fetchDocuments(): Promise<LegalDocument[]> {
  const r = await legalDb.from("legal_documents").select("*").order("sort_order");
  if (r.error && isMissingSchema(r.error)) return [];
  return (check(r) ?? []) as LegalDocument[];
}

export async function fetchVersion(id: string): Promise<LegalVersion | null> {
  return (check(await legalDb.from("legal_document_versions").select("*").eq("id", id).maybeSingle()) ?? null) as LegalVersion | null;
}

export async function fetchCompany(): Promise<CompanySettings | null> {
  const r = await legalDb.from("legal_company_settings").select("*").maybeSingle();
  if (r.error && isMissingSchema(r.error)) return null;
  return (check(r) ?? null) as CompanySettings | null;
}

/** Documento público pelo endereço: só a versão vigente (publicada). */
export async function fetchPublishedBySlug(slug: string): Promise<{ doc: LegalDocument | null; version: LegalVersion | null }> {
  const d = await legalDb.from("legal_documents").select("*").eq("slug", slug).maybeSingle();
  if (d.error && isMissingSchema(d.error)) return { doc: null, version: null };
  const doc = check(d) as LegalDocument | null;
  if (!doc?.current_version_id) return { doc, version: null };
  const version = await fetchVersion(doc.current_version_id);
  return { doc, version: version?.status === "publicado" ? version : null };
}
