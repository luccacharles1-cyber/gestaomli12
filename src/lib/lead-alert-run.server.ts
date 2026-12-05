// Rodada do alerta de lead sem resposta — SOMENTE SERVIDOR (tarefa agendada da Netlify).
// O banco escolhe e reivindica os períodos sem resposta (lead_alert_claim, que confere a pendência e
// impede duplicar entre execuções paralelas); aqui só enviamos ao Pushcut e registramos o resultado.
import { conversationLink, pushcutPayload } from "./lead-alert";

type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

export type ClaimedAlert = { alert_id: string; conv_id: string; client_name: string | null; phone: string | null; waiting_since: string; attempt: number };

export type LeadAlertDeps = {
  rpc: Rpc;
  fetch: typeof fetch;
  webhookUrl: string;
  storeId: string;
  appUrl: string;
  now?: () => Date;
  timeoutMs?: number;
};

export type LeadAlertResult = { claimed: number; sent: number; failed: number; uncertain: number };

export async function runLeadAlerts(d: LeadAlertDeps): Promise<LeadAlertResult> {
  const claim = await d.rpc("lead_alert_claim", { _store: d.storeId });
  if (claim.error) throw new Error(`lead_alert_claim: ${claim.error.message}`);
  const alerts = (claim.data ?? []) as ClaimedAlert[];
  const out: LeadAlertResult = { claimed: alerts.length, sent: 0, failed: 0, uncertain: 0 };

  for (const a of alerts) {
    const body = pushcutPayload({
      clientName: a.client_name,
      phone: a.phone,
      waitingSince: a.waiting_since,
      now: (d.now ?? (() => new Date()))(),
      url: conversationLink(d.appUrl, d.storeId, a.conv_id),
      conversationId: a.conv_id,
    });
    let result: "enviado" | "erro" | "incerto";
    let error: string | null = null;
    try {
      const r = await d.fetch(d.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(d.timeoutMs ?? 8000),
      });
      if (r.ok) result = "enviado";
      else {
        // Recusa explícita: nada foi entregue, então pode tentar de novo na próxima rodada.
        result = "erro";
        error = `Pushcut HTTP ${r.status}`;
      }
    } catch (e) {
      // Tempo esgotado/queda: a notificação pode ter saído. Não reenvia, para nunca duplicar.
      result = "incerto";
      error = e instanceof Error ? e.message : String(e);
    }
    out[result === "enviado" ? "sent" : result === "erro" ? "failed" : "uncertain"]++;
    const fin = await d.rpc("lead_alert_finish", { _id: a.alert_id, _result: result, _error: error });
    if (fin.error) console.error("[lead-alert] falha ao registrar resultado", a.alert_id, fin.error.message);
  }
  return out;
}
