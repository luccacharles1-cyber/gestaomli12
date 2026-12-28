import { describe, expect, it } from "vitest";
import { parsePlatformEvent, platformPaymentConfig } from "./platform-billing.server";
import { Route } from "@/routes/api/public/plataforma/payment-webhook";

const event = { event_id: "e1", payment_id: "p1", occurred_at: "2026-12-28T12:00:00Z", status: "pago", store_ref: "3f0c9a52-5b1e-4c58-9d0a-0a6f3f1f7c11", amount: "99.90" };
const post = (body: string, headers: Record<string, string> = {}) =>
  (Route.options as unknown as { server: { handlers: { POST: (a: { request: Request }) => Promise<Response> } } }).server.handlers.POST({
    request: new Request("https://x/api/public/plataforma/payment-webhook", { method: "POST", body, headers }) });

describe("webhook das mensalidades", () => {
  it("valida o evento e recusa o que não identifica a loja ou tem status desconhecido", () => {
    expect(parsePlatformEvent(event)).toMatchObject({ status: "pago", amount: 99.9 });
    expect(parsePlatformEvent({ ...event, store_ref: undefined })).toBeNull();
    expect(parsePlatformEvent({ ...event, status: "approved" })).toBeNull();
    expect(parsePlatformEvent({ ...event, amount: "-1" })).toBeNull();
    expect(parsePlatformEvent(null)).toBeNull();
  });
  it("sem configuração completa fica desligado", async () => {
    expect(platformPaymentConfig({ PLATFORM_PAYMENT_PROVIDER: "x", PLATFORM_PAYMENT_WEBHOOK_SECRET: "curto" })).toBeNull();
    expect((await post(JSON.stringify(event))).status).toBe(503);
  });
  it("recusa assinatura ausente ou errada antes de processar", async () => {
    process.env["PLATFORM_PAYMENT_PROVIDER"] = "teste";
    process.env["PLATFORM_PAYMENT_WEBHOOK_SECRET"] = "s".repeat(32);
    try {
      expect((await post(JSON.stringify(event))).status).toBe(401);
      expect((await post(JSON.stringify(event), { "X-MLI-Signature": `sha256=${"0".repeat(64)}` })).status).toBe(401);
    } finally {
      delete process.env["PLATFORM_PAYMENT_PROVIDER"];
      delete process.env["PLATFORM_PAYMENT_WEBHOOK_SECRET"];
    }
  });
});
