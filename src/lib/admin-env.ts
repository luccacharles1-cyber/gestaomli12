// Situação das credenciais de integração no servidor, sem expor nenhum valor.

export const SERVER_INTEGRATIONS = [
  { id: "supabase_admin", label: "Supabase (servidor)", keys: ["SUPABASE_SERVICE_ROLE_KEY"] },
  { id: "whatsapp", label: "WhatsApp (Meta)", keys: ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"] },
  { id: "instagram", label: "Instagram (Meta)", keys: ["INSTAGRAM_APP_ID", "INSTAGRAM_APP_SECRET", "INSTAGRAM_VERIFY_TOKEN"] },
  { id: "google", label: "Google Contatos", keys: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] },
  { id: "mercado_phone", label: "Mercado Phone", keys: ["MERCADO_PHONE_API_KEY"] },
  { id: "anthropic", label: "MLI AI Admin (Claude)", keys: ["ANTHROPIC_API_KEY"] },
  { id: "mdm_vendor", label: "Fornecedor de MDM", keys: ["MDM_VENDOR", "MDM_VENDOR_API_KEY"] },
  { id: "mdm_payment", label: "Pagamento do MDM", keys: ["MDM_PAYMENT_PROVIDER", "MDM_PAYMENT_WEBHOOK_SECRET"] },
  { id: "mdm_asaas", label: "Asaas dos pacotes do MDM", keys: ["MDM_ASAAS_API_KEY"] },
  { id: "platform_payment", label: "Mensalidades do Gestão", keys: ["PLATFORM_PAYMENT_PROVIDER", "PLATFORM_PAYMENT_WEBHOOK_SECRET"] },
  { id: "pushcut", label: "Alerta de lead (Pushcut)", keys: ["PUSHCUT_LEAD_ALERT_WEBHOOK_URL"] },
] as const;

export type ServerIntegrationStatus = { id: string; label: string; configured: number; total: number; missing: string[] };

export function serverEnvStatus(env: Record<string, string | undefined>): ServerIntegrationStatus[] {
  return SERVER_INTEGRATIONS.map((i) => {
    const missing = i.keys.filter((k) => !env[k]?.trim());
    return { id: i.id, label: i.label, configured: i.keys.length - missing.length, total: i.keys.length, missing };
  });
}
