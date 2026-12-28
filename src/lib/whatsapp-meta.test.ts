import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { resolveGraphPath, sha256Hex, splitMetaWebhook, verificationChallenge, verifyMetaSignature } from "./whatsapp-meta";
import { phoneKey, sentFromPhone } from "./whatsapp";

const ids = { phoneNumberId: "111", businessAccountId: "222" };
const meta = { display_phone_number: "553100000000", phone_number_id: "111" };

function delivery(changes: Array<{ field: string; value: Record<string, unknown> }>, entries = 1) {
  return { object: "whatsapp_business_account", entry: Array.from({ length: entries }, (_, i) => ({ id: `waba${i}`, changes })) };
}

describe("whatsapp-meta: rotas da Graph API", () => {
  it("traduz as rotas usadas pelo app", () => {
    expect(resolveGraphPath("/phone_number?fields=a,b", ids)).toBe("/111?fields=a,b");
    expect(resolveGraphPath("/messages", ids)).toBe("/111/messages");
    expect(resolveGraphPath("/message_templates?limit=100", ids)).toBe("/222/message_templates?limit=100");
    expect(resolveGraphPath("/media/abc%2F1", ids)).toBe("/abc%2F1");
  });
  it("exige a conta comercial para modelos e recusa rotas desconhecidas", () => {
    expect(() => resolveGraphPath("/message_templates", { phoneNumberId: "1" })).toThrow(/Conta do WhatsApp Business/);
    expect(() => resolveGraphPath("/outra", ids)).toThrow();
  });
});

describe("whatsapp-meta: segurança do webhook", () => {
  it("aceita só a assinatura HMAC correta do corpo bruto", async () => {
    const body = JSON.stringify(delivery([]));
    const sig = "sha256=" + createHmac("sha256", "segredo").update(body).digest("hex");
    expect(await verifyMetaSignature(body, sig, "segredo")).toBe(true);
    expect(await verifyMetaSignature(body + " ", sig, "segredo")).toBe(false);
    expect(await verifyMetaSignature(body, sig, "outro")).toBe(false);
    expect(await verifyMetaSignature(body, null, "segredo")).toBe(false);
    expect(await verifyMetaSignature(body, "sha1=abc", "segredo")).toBe(false);
  });
  it("responde ao desafio de cadastro apenas com o token certo", () => {
    const url = new URL("https://x/api?hub.mode=subscribe&hub.verify_token=tk&hub.challenge=42");
    expect(verificationChallenge(url, "tk")).toBe("42");
    expect(verificationChallenge(url, "errado")).toBeNull();
    expect(verificationChallenge(url, undefined)).toBeNull();
  });
});

describe("whatsapp-meta: separação dos eventos", () => {
  it("separa mensagem do cliente, status e eco do celular em eventos distintos", () => {
    const events = splitMetaWebhook(
      delivery([
        { field: "messages", value: { metadata: meta, messages: [{ id: "wamid.in", from: "5531999999999", type: "text", text: { body: "oi" } }] } },
        { field: "messages", value: { metadata: meta, statuses: [{ id: "wamid.out", status: "delivered" }] } },
        { field: "smb_message_echoes", value: { metadata: meta, message_echoes: [{ id: "wamid.cel", to: "5531999999999", type: "text" }] } },
      ]),
      "h",
    );
    expect(events.map((e) => e.event)).toEqual(["whatsapp.message", "whatsapp.status", "whatsapp.message_echo"]);
    // Cada evento fica no formato que wa_process_event lê: entry[0].changes[0].
    for (const e of events) expect((e.payload as any).entry[0].changes).toHaveLength(1);
    expect(new Set(events.map((e) => e.delivery_id)).size).toBe(3);
  });
  it("não perde mudanças de várias entradas na mesma entrega", () => {
    const events = splitMetaWebhook(delivery([{ field: "messages", value: { messages: [{ id: "a" }] } }], 3), "h");
    expect(events).toHaveLength(3);
  });
  it("reenvio do mesmo corpo gera os mesmos ids (sem duplicar)", async () => {
    const body = JSON.stringify(delivery([{ field: "messages", value: { messages: [{ id: "a" }] } }]));
    const a = splitMetaWebhook(JSON.parse(body), await sha256Hex(body));
    const b = splitMetaWebhook(JSON.parse(body), await sha256Hex(body));
    expect(a.map((e) => e.delivery_id)).toEqual(b.map((e) => e.delivery_id));
  });
  it("ignora objetos que não são do WhatsApp", () => {
    expect(splitMetaWebhook({ object: "page", entry: [] }, "h")).toEqual([]);
    expect(splitMetaWebhook(null, "h")).toEqual([]);
  });
});

describe("whatsapp: origem da mensagem enviada", () => {
  it("diferencia CRM, celular e cliente", () => {
    expect(sentFromPhone({ direction: "out", sent_by: "u1", client_token: "t1" })).toBe(false);
    expect(sentFromPhone({ direction: "out", sent_by: null, client_token: null })).toBe(true);
    expect(sentFromPhone({ direction: "in", sent_by: null, client_token: null })).toBe(false);
  });
});

describe("whatsapp: mesma pessoa com ou sem o nono dígito", () => {
  it("unifica as formas do mesmo celular brasileiro (igual a wa_phone_key no banco)", () => {
    const key = "553199990000";
    for (const p of ["(31) 99999-0000", "+55 31 9999-0000", "553199990000", "5531999990000"]) expect(phoneKey(p)).toBe(key);
  });
  it("mantém fixos e internacionais e descarta números curtos", () => {
    expect(phoneKey("(31) 3333-4444")).toBe("553133334444");
    // Limite herdado de normalizePhone: até 11 dígitos é tratado como número brasileiro. O banco faz o mesmo.
    expect(phoneKey("+1 415 555 0100")).toBe(phoneKey("14155550100"));
    expect(phoneKey("+1 415 555 0100")).toBe("551455550100");
    expect(phoneKey("123")).toBeNull();
  });
  it("guarda a hora do evento da Meta (entry.time) para ordenar desconexão e reconexão", () => {
    const body = {
      object: "whatsapp_business_account",
      entry: [{ id: "waba1", time: 1768477204, changes: [{ field: "account_update", value: { event: "ACCOUNT_RECONNECTED" } }] }],
    };
    const [e] = splitMetaWebhook(body, "h");
    expect(e).toMatchObject({ event: "whatsapp.account_update" });
    const first = (p: unknown) => (p as { entry: Array<Record<string, unknown>> }).entry[0];
    expect(first(e!.payload)).toMatchObject({ id: "waba1", time: 1768477204 });
    const noTime = { ...body, entry: [{ ...body.entry[0]!, time: undefined }] };
    const [semHora] = splitMetaWebhook(noTime, "h");
    expect(first(semHora!.payload)).not.toHaveProperty("time");
  });
});
