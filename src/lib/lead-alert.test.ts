import { describe, expect, it, vi } from "vitest";
import { appBaseUrl, conversationLink, formatWait, formatWhatsAppPhone, leadAlertStoreId, pushcutPayload } from "./lead-alert";
import { runLeadAlerts, type ClaimedAlert } from "./lead-alert-run.server";
import { safeAccountRedirect } from "./account-auth";

const STORE = "62daf78e-3e80-44f4-bae7-a8c77b38b0be";
const CONV = "0b8f1c3e-1111-4222-8333-944455556666";

describe("Alerta de lead — mensagem do Pushcut", () => {
  it("título, nome do cliente e tempo de espera; abre a conversa ao tocar", () => {
    const p = pushcutPayload({ clientName: "Ana Souza", phone: "551198765432", waitingSince: "2026-12-05T14:00:00Z", now: new Date("2026-12-05T14:12:30Z"), url: "https://x/app", conversationId: CONV });
    expect(p.title).toBe("Lead aguardando resposta");
    expect(p.text).toBe("Ana Souza está esperando resposta há 12 min.");
    expect(p.defaultAction.url).toBe("https://x/app");
    expect(p.threadId).toBe(`lead-${CONV}`);
  });
  it("sem nome cadastrado, mostra o número do WhatsApp formatado", () => {
    const base = { waitingSince: "2026-12-05T14:00:00Z", now: new Date("2026-12-05T14:10:00Z"), url: "https://x/app", conversationId: CONV };
    for (const clientName of [null, "", "   "]) {
      expect(pushcutPayload({ ...base, clientName, phone: "551198765432" }).text).toBe("+55 (11) 99876-5432 está esperando resposta há 10 min.");
    }
  });
  it("formata números do WhatsApp", () => {
    expect(formatWhatsAppPhone("551198765432")).toBe("+55 (11) 99876-5432"); // como a Meta entrega (sem o 9)
    expect(formatWhatsAppPhone("5511998765432")).toBe("+55 (11) 99876-5432");
    expect(formatWhatsAppPhone("(21) 98765-4321")).toBe("+55 (21) 98765-4321");
    expect(formatWhatsAppPhone("551132654321")).toBe("+55 (11) 3265-4321"); // fixo: sem nono dígito
    expect(formatWhatsAppPhone("14155552671")).toBe("+14155552671");
    expect(formatWhatsAppPhone("")).toBe("Número desconhecido");
  });
  it("formata o tempo de espera", () => {
    expect(formatWait(10.9)).toBe("10 min");
    expect(formatWait(60)).toBe("1 h");
    expect(formatWait(75)).toBe("1 h 15 min");
  });
  it("link leva à conversa e à loja, e passa pelo login sem perder o destino", () => {
    const url = conversationLink("https://gestao.example/", STORE, CONV);
    expect(url).toBe(`https://gestao.example/app/atendimento?conversa=${CONV}&loja=${STORE}`);
    const path = url.replace("https://gestao.example", "");
    expect(safeAccountRedirect(path)).toBe(path);
  });
  it("loja: a do alerta, senão a do Mercado Phone; endereço do site obrigatório", () => {
    expect(leadAlertStoreId({ PUSHCUT_LEAD_ALERT_STORE_ID: STORE, MERCADO_PHONE_STORE_ID: CONV })).toBe(STORE);
    expect(leadAlertStoreId({ MERCADO_PHONE_STORE_ID: STORE })).toBe(STORE);
    expect(leadAlertStoreId({ PUSHCUT_LEAD_ALERT_STORE_ID: "loja" })).toBeNull();
    expect(appBaseUrl({ VITE_PUBLIC_APP_URL: "https://a.example/" })).toBe("https://a.example");
    expect(appBaseUrl({ URL: "https://site.netlify.app" })).toBe("https://site.netlify.app");
    expect(appBaseUrl({})).toBeNull();
  });
});

describe("Alerta de lead — rodada agendada", () => {
  const alert: ClaimedAlert = { alert_id: "a1", conv_id: CONV, client_name: "Ana", phone: "551198765432", waiting_since: "2026-12-05T14:00:00Z", attempt: 1 };
  const setup = (claimed: ClaimedAlert[], respond: () => Promise<Response>) => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => { calls.push([fn, args]); return { data: fn === "lead_alert_claim" ? claimed : null, error: null }; });
    const fetchFn = vi.fn(respond) as unknown as typeof fetch;
    return { calls, fetchFn, run: () => runLeadAlerts({ rpc, fetch: fetchFn, webhookUrl: "https://api.pushcut.io/x/notifications/Lead", storeId: STORE, appUrl: "https://g.example", now: () => new Date("2026-12-05T14:11:00Z") }) };
  };

  it("envia ao Pushcut e registra 'enviado'", async () => {
    const s = setup([alert], async () => new Response("{}", { status: 200 }));
    expect(await s.run()).toEqual({ claimed: 1, sent: 1, failed: 0, uncertain: 0 });
    const body = JSON.parse(((s.fetchFn as unknown as { mock: { calls: Array<[string, RequestInit]> } }).mock.calls[0]![1].body) as string);
    expect(body.text).toBe("Ana está esperando resposta há 11 min.");
    expect(body.defaultAction.url).toContain(`conversa=${CONV}`);
    expect(s.calls[1]).toEqual(["lead_alert_finish", { _id: "a1", _result: "enviado", _error: null }]);
  });
  it("cliente sem nome: a notificação enviada leva o número formatado", async () => {
    const s = setup([{ ...alert, client_name: null }], async () => new Response("{}", { status: 200 }));
    await s.run();
    const body = JSON.parse(((s.fetchFn as unknown as { mock: { calls: Array<[string, RequestInit]> } }).mock.calls[0]![1].body) as string);
    expect(body.text).toBe("+55 (11) 99876-5432 está esperando resposta há 11 min.");
  });
  it("sem nada pendente, não chama o Pushcut", async () => {
    const s = setup([], async () => new Response("{}"));
    expect((await s.run()).claimed).toBe(0);
    expect(s.fetchFn).not.toHaveBeenCalled();
  });
  it("recusa do Pushcut vira 'erro' (pode tentar de novo)", async () => {
    const s = setup([alert], async () => new Response("bad", { status: 404 }));
    await s.run();
    expect(s.calls[1]![1]).toMatchObject({ _result: "erro", _error: "Pushcut HTTP 404" });
  });
  it("queda/tempo esgotado vira 'incerto' (nunca reenviado, sem duplicar)", async () => {
    const s = setup([alert], async () => { throw new Error("timeout"); });
    await s.run();
    expect(s.calls[1]![1]).toMatchObject({ _result: "incerto", _error: "timeout" });
  });
});
