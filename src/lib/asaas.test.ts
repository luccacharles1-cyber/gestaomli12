import { beforeEach, describe, expect, it, vi } from "vitest";
import { AsaasError, asaasClient, decrypt, encrypt, ensureWebhook, findOrCreatePayment, hashToken, parseAsaasEvent, tokenMatches, type Call } from "./asaas.server";

beforeEach(() => vi.stubEnv("BILLING_ENCRYPTION_KEY", "x".repeat(40)));
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

describe("asaas", () => {
  it("cifra a chave e só abre para a mesma loja e o mesmo segredo", () => {
    const e = encrypt("$aact_segredo", "loja1");
    expect(e).not.toContain("segredo");
    expect(decrypt(e, "loja1")).toBe("$aact_segredo");
    expect(() => decrypt(e, "loja2")).toThrow();
    vi.stubEnv("BILLING_ENCRYPTION_KEY", "curta");
    expect(() => encrypt("a", "loja1")).toThrow(/BILLING_ENCRYPTION_KEY/);
  });
  it("confere o token do aviso", () => expect([tokenMatches("a", hashToken("a")), tokenMatches("b", hashToken("a")), tokenMatches(null, hashToken("a"))]).toEqual([true, false, false]));
  it("separa recusa de falta de resposta", async () => {
    const err = async (f: typeof fetch) => asaasClient("sandbox", "k", f)("GET", "/x").catch((e) => e as AsaasError);
    expect(await err(async () => { throw new Error("rede"); })).toMatchObject({ uncertain: true });
    expect(await err(async () => json({}, 500))).toMatchObject({ uncertain: true });
    expect(await err(async () => json({ errors: [{ description: "CPF inválido" }] }, 400))).toMatchObject({ uncertain: false, message: "Asaas: CPF inválido" });
  });
  it("usa o ambiente certo e envia a chave no cabeçalho", async () => {
    const f = vi.fn(async (_u: unknown, _i?: RequestInit) => json({ ok: 1 }));
    await asaasClient("sandbox", "k", f as typeof fetch)("GET", "/x");
    expect(f.mock.calls[0]![0]).toBe("https://api-sandbox.asaas.com/v3/x");
    expect(f.mock.calls[0]![1]!.headers).toMatchObject({ access_token: "k" });
  });
  it("não duplica cobrança nem aviso numa nova tentativa", async () => {
    const calls: string[] = [];
    const call = (async (m: string, p: string) => { calls.push(`${m} ${p.split("?")[0]}`); return m === "GET" ? { data: [{ id: "p1", url: "u" }] } : { id: "novo" }; }) as Call;
    expect((await findOrCreatePayment(call, { reference: "r", customer: "c", value: 10, dueDate: "2026-12-30", description: "d", card: false })).id).toBe("p1");
    await ensureWebhook(call, "u", "e", "t");
    expect(calls).toEqual(["GET /payments", "GET /webhooks", "PUT /webhooks/p1"]);
  });
  it("cobra crédito e débito pela fatura de cartão, sem dados do cartão", async () => {
    const bodies: unknown[] = [];
    const call = (async (m: string, _p: string, b: unknown) => { if (m === "POST") bodies.push(b); return m === "GET" ? { data: [] } : { id: "n" }; }) as Call;
    await findOrCreatePayment(call, { reference: "r", customer: "c", value: 10, dueDate: "2026-12-30", description: "d", card: true });
    expect(bodies).toEqual([{ customer: "c", billingType: "CREDIT_CARD", value: 10, dueDate: "2026-12-30", description: "d", externalReference: "r" }]);
  });
  it("lê o evento e recusa formato estranho", () => {
    expect(parseAsaasEvent({ id: "e", event: "PAYMENT_RECEIVED", payment: { id: "p", value: 10.5, paymentDate: "2026-12-26" } })).toEqual({ id: "e", type: "PAYMENT_RECEIVED", paymentId: "p", value: 10.5, net: null, billing: null, paidOn: "2026-12-26", creditOn: null, reference: null });
    expect(parseAsaasEvent({ id: "e", event: "PAYMENT_CONFIRMED", payment: { id: "p", value: 100, netValue: 94.51, billingType: "CREDIT_CARD", confirmedDate: "2026-12-26", estimatedCreditDate: "2027-01-27" } })).toMatchObject({ net: 94.51, billing: "CREDIT_CARD", paidOn: "2026-12-26", creditOn: "2027-01-27" });
    expect([parseAsaasEvent(null), parseAsaasEvent({ id: "e", event: "X" })]).toEqual([null, null]);
  });
});
