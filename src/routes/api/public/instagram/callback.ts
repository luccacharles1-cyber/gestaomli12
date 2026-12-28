import { createFileRoute } from "@tanstack/react-router";
import { verifyIgState } from "@/lib/instagram";
import { dbError } from "@/lib/public-error";

/** Volta do Login do Instagram: liga a conta à loja do state assinado (gerado só para o dono) e carrega o histórico. */
export const Route = createFileRoute("/api/public/instagram/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const { igEnv, exchangeCode, subscribeWebhooks, importHistory } =
          await import("@/lib/instagram.server");
        const env = igEnv();
        const back = (status: "ok" | "erro", motivo?: string) => {
          const base = env.redirectUri
            ? env.redirectUri.replace(/\/api\/public\/instagram\/callback$/, "")
            : url.origin;
          const q = new URLSearchParams({
            instagram: status,
            ...(motivo ? { motivo: motivo.slice(0, 300) } : {}),
          });
          return new Response(null, {
            status: 302,
            headers: { Location: `${base}/app/configuracoes?${q.toString()}` },
          });
        };
        if (!env.appSecret) return back("erro", "Instagram não configurado no servidor.");
        if (url.searchParams.get("error"))
          return back(
            "erro",
            url.searchParams.get("error_description") ?? "Login do Instagram cancelado.",
          );
        const state = await verifyIgState(url.searchParams.get("state"), env.appSecret);
        if (!state)
          return back("erro", "Link de conexão inválido ou expirado. Clique em Conectar de novo.");
        const code = (url.searchParams.get("code") ?? "").replace(/#_$/, "");
        if (!code) return back("erro", "A Meta não devolveu o código de autorização.");

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const admin = supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
        // Quem gerou o link ainda precisa ser dono da loja.
        const owner = await admin
          .from("store_members")
          .select("user_id")
          .eq("store_id", state.s)
          .eq("user_id", state.u)
          .eq("role", "owner")
          .maybeSingle();
        if (!owner.data)
          return back("erro", "Só o proprietário da loja pode conectar o Instagram.");
        try {
          const acc = await exchangeCode(code);
          const other = await admin
            .from("instagram_connections")
            .select("store_id")
            .eq("ig_user_id", acc.igUserId)
            .neq("store_id", state.s)
            .neq("status", "desconectado")
            .maybeSingle();
          if (other.data)
            return back(
              "erro",
              `A conta @${acc.username ?? acc.igUserId} já está conectada a outra loja.`,
            );
          const now = new Date().toISOString();
          const c = await admin.from("instagram_connections").upsert(
            {
              store_id: state.s,
              ig_user_id: acc.igUserId,
              ig_scoped_id: acc.scopedId,
              username: acc.username,
              name: acc.name,
              status: "conectado",
              status_reason: null,
              token_expires_at: acc.expiresAt,
              connected_by: state.u,
              connected_at: now,
              updated_at: now,
            },
            { onConflict: "store_id" },
          );
          if (c.error) throw dbError("instagram-callback", c.error);
          const cred = await admin
            .from("instagram_credentials")
            .upsert(
              { store_id: state.s, access_token: acc.token, updated_at: now },
              { onConflict: "store_id" },
            );
          if (cred.error) throw dbError("instagram-callback", cred.error);
          const subError = await subscribeWebhooks(acc.token);
          if (subError)
            await admin
              .from("instagram_connections")
              .update({
                status: "erro",
                status_reason: `Conta conectada, mas a Meta não ativou o recebimento de mensagens: ${subError}`,
              })
              .eq("store_id", state.s);
          const hist = await importHistory(admin, state.s, acc.igUserId, acc.token);
          await admin
            .from("instagram_connections")
            .update({
              history_imported_at: new Date().toISOString(),
              history_note: hist.error
                ? `Histórico não carregado: ${hist.error}`
                : `Carregadas ${hist.messages} mensagem(ns) de ${hist.conversations} conversa(s). A Meta só libera as 20 mensagens mais recentes de cada conversa.`,
            })
            .eq("store_id", state.s);
          return back(subError ? "erro" : "ok", subError ?? undefined);
        } catch (e) {
          return back("erro", e instanceof Error ? e.message : "Falha ao conectar o Instagram.");
        }
      },
    },
  },
});
