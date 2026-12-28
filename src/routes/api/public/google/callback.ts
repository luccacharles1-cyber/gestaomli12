import { createFileRoute } from "@tanstack/react-router";
import { verifyIgState } from "@/lib/instagram";
import { dbError } from "@/lib/public-error";

/** Volta do login do Google: liga a conta Google à loja do state assinado (gerado só para o dono). */
export const Route = createFileRoute("/api/public/google/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const { googleEnv } = await import("@/lib/google-contacts");
        const env = googleEnv(process.env);
        const back = (status: "ok" | "erro", motivo?: string) => {
          const q = new URLSearchParams({ google: status, ...(motivo ? { motivo: motivo.slice(0, 300) } : {}) });
          return new Response(null, { status: 302, headers: { Location: `${env.appBase ?? url.origin}/app/configuracoes?${q}` } });
        };
        if (!env.clientId || !env.clientSecret || !env.redirectUri) return back("erro", "Google não configurado no servidor.");
        if (url.searchParams.get("error")) return back("erro", url.searchParams.get("error") === "access_denied" ? "Conexão com o Google cancelada." : `Google: ${url.searchParams.get("error")}`);
        const state = await verifyIgState(url.searchParams.get("state"), env.clientSecret);
        if (!state) return back("erro", "Link de conexão inválido ou expirado. Clique em Conectar de novo.");
        const code = url.searchParams.get("code");
        if (!code) return back("erro", "O Google não devolveu o código de autorização.");

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const admin = supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
        // Quem gerou o link ainda precisa ser dono da loja.
        const owner = await admin.from("store_members").select("user_id").eq("store_id", state.s).eq("user_id", state.u).eq("role", "owner").maybeSingle();
        if (!owner.data) return back("erro", "Só o proprietário da loja pode conectar a conta Google.");
        try {
          const { exchangeGoogleCode } = await import("@/lib/google-contacts.server");
          const acc = await exchangeGoogleCode(fetch, { code, clientId: env.clientId, clientSecret: env.clientSecret, redirectUri: env.redirectUri });
          const other = await admin
            .from("google_contacts_connections")
            .select("store_id")
            .eq("google_sub", acc.sub)
            .neq("store_id", state.s)
            .neq("status", "desconectado")
            .maybeSingle();
          if (other.data) return back("erro", `A conta ${acc.email ?? "Google"} já está conectada a outra loja. Use uma conta Google para cada loja.`);
          const now = new Date().toISOString();
          const cred = await admin
            .from("google_contacts_credentials")
            .upsert({ store_id: state.s, refresh_token: acc.refreshToken, access_token: acc.accessToken, access_expires_at: acc.expiresAt, updated_at: now }, { onConflict: "store_id" });
          if (cred.error) throw dbError("google-callback", cred.error);
          const c = await admin.from("google_contacts_connections").upsert(
            { store_id: state.s, google_sub: acc.sub, google_email: acc.email, status: "conectado", status_reason: null, connected_by: state.u, connected_at: now, checked_at: now, updated_at: now },
            { onConflict: "store_id" },
          );
          if (c.error) throw dbError("google-callback", c.error);
          return back("ok");
        } catch (e) {
          return back("erro", e instanceof Error ? e.message : "Falha ao conectar a conta Google.");
        }
      },
    },
  },
});
