// Processamento dos eventos do webhook do Instagram — SOMENTE SERVIDOR.
// Grava cada evento (idempotente por delivery_id) e depois a mensagem (idempotente pelo mid da Meta).
import type { IgEvent } from "./instagram";
import { fetchProfile, storeConnection, storeMessage } from "./instagram.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- cliente admin do Supabase (service role)
type Admin = any;

/** Devolve true se algum evento falhou (a Meta reenvia; o reenvio não duplica). */
export async function processInstagramEvents(admin: Admin, events: IgEvent[]): Promise<boolean> {
  const ins = await admin.from("instagram_webhook_events").upsert(
    events.map((e) => ({ delivery_id: e.delivery_id, ig_user_id: e.ig_user_id, payload: e.raw })),
    { onConflict: "delivery_id", ignoreDuplicates: true },
  );
  if (ins.error) {
    console.error("ig inbox", ins.error);
    return true;
  }

  // A conta destinatária identifica a loja (cada conta do Instagram fica em uma loja só).
  const accounts = [...new Set(events.map((e) => e.ig_user_id))];
  const conns = await admin
    .from("instagram_connections")
    .select("store_id, ig_user_id, ig_scoped_id, status")
    .or(accounts.map((a) => `ig_user_id.eq.${a},ig_scoped_id.eq.${a}`).join(","));
  const storeOf = (account: string) =>
    (conns.data ?? []).find(
      (c: { ig_user_id: string; ig_scoped_id: string | null }) =>
        c.ig_user_id === account || c.ig_scoped_id === account,
    )?.store_id as string | undefined;

  let failed = false;
  const tokens = new Map<string, string | null>();
  for (const e of events) {
    let error: string | null = null;
    let threw = false;
    try {
      const storeId = storeOf(e.ig_user_id);
      if (!storeId) error = "Conta do Instagram não vinculada a nenhuma loja.";
      else if ((e.kind === "message" || e.kind === "echo") && e.igsid && e.mid) {
        let name: string | null = null;
        let username: string | null = null;
        if (e.kind === "message") {
          const known = await admin
            .from("conversations")
            .select("contact_username")
            .eq("store_id", storeId)
            .eq("channel", "instagram")
            .eq("phone", e.igsid)
            .maybeSingle();
          if (!known.data?.contact_username) {
            if (!tokens.has(storeId))
              tokens.set(
                storeId,
                await storeConnection(admin, storeId)
                  .then((c) => c.token)
                  .catch(() => null),
              );
            const token = tokens.get(storeId);
            if (token) ({ name, username } = await fetchProfile(e.igsid, token));
          }
        }
        await storeMessage(admin, {
          storeId,
          igsid: e.igsid,
          direction: e.kind === "echo" ? "out" : "in",
          mid: e.mid,
          body: e.text,
          type: e.type,
          sentAt: e.timestamp,
          name,
          username,
        });
      } else if (e.kind === "edit" && e.mid) {
        await admin
          .from("messages")
          .update({ body: e.text, edited_at: new Date().toISOString() })
          .eq("store_id", storeId)
          .eq("wa_message_id", e.mid);
      }
      if (storeId)
        await admin
          .from("instagram_connections")
          .update({ last_webhook_at: new Date().toISOString() })
          .eq("store_id", storeId);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      threw = true;
      failed = true;
      console.error("ig process", error);
    }
    await admin
      .from("instagram_webhook_events")
      .update({
        processed_at: threw ? null : new Date().toISOString(),
        processing_error: error,
        attempts: 1,
      })
      .eq("delivery_id", e.delivery_id);
  }
  return failed;
}
