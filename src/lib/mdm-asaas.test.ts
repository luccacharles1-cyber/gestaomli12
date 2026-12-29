import { describe, expect, it } from "vitest";
import { tokenMatches, hashToken } from "./asaas.server";
import { checkoutBody, checkoutState, checkoutUrl, mdmAsaas, parseCheckoutEvent } from "./mdm-asaas.server";

const order = { method: "pix" as const, amount: "3600.00", quantity: 30, name: "30 certificados · 12 meses", term: 12 };
const pay = (status: string, value: number, checkoutSession = "c1") => ({ id: "p", status, value, checkoutSession });

describe("conta do Asaas da plataforma", () => {
  it("sem chave fica desligado; ambiente vem do prefixo; chave estranha é recusada", () => {
    expect(mdmAsaas({})).toBeNull();
    expect(mdmAsaas({ MDM_ASAAS_API_KEY: "$aact_prod_abc" })?.environment).toBe("producao");
    expect(mdmAsaas({ MDM_ASAAS_API_KEY: "\\$aact_hmlg_abc" })?.environment).toBe("sandbox");
    expect(() => mdmAsaas({ MDM_ASAAS_API_KEY: "qualquer" })).toThrow(/não parece uma chave/);
  });
  it("token do aviso muda com a chave e não a revela", () => {
    const a = mdmAsaas({ MDM_ASAAS_API_KEY: "$aact_prod_abc" })!, b = mdmAsaas({ MDM_ASAAS_API_KEY: "$aact_prod_abd" })!;
    expect(a.webhookToken).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenMatches(a.webhookToken, hashToken(a.webhookToken))).toBe(true);
    expect(tokenMatches(b.webhookToken, hashToken(a.webhookToken))).toBe(false);
    expect(tokenMatches(null, hashToken(a.webhookToken))).toBe(false);
  });
});

describe("página de pagamento", () => {
  it("Pix: valor fechado do pacote, sem parcelas", () => {
    const b = checkoutBody(order, "ref", "https://x.com", 12);
    expect(b).toMatchObject({ billingTypes: ["PIX"], chargeTypes: ["DETACHED"], externalReference: "ref", items: [{ quantity: 1, value: 3600 }] });
    expect(b).not.toHaveProperty("installment");
  });
  it("cartão: parcelas até o limite de cada pacote (1x, 3x, 6x, 9x, 12x)", () => {
    const n = [1, 10, 20, 30, 50].map((quantity) => checkoutBody({ ...order, method: "cartao", quantity }, "r", "https://x.com", 12).installment?.maxInstallmentCount ?? 1);
    expect(n).toEqual([1, 3, 6, 9, 12]);
    expect(checkoutBody({ ...order, method: "cartao" }, "r", "https://x.com", 12)).toMatchObject({ billingTypes: ["CREDIT_CARD"], chargeTypes: ["DETACHED", "INSTALLMENT"] });
  });
  it("nome do item cabe no limite do Asaas (30)", () => {
    expect(checkoutBody({ ...order, name: "x".repeat(50) }, "r", "https://x.com", 12).items[0]!.name).toHaveLength(30);
  });
  it("só redireciona para o Asaas", () => {
    expect(checkoutUrl("producao", "c1", "https://asaas.com/checkoutSession/show/c1")).toBe("https://asaas.com/checkoutSession/show/c1");
    for (const bad of ["https://asaas.com.golpe.io/x", "javascript:alert(1)", "http://asaas.com/x", null])
      expect(checkoutUrl("producao", "c1", bad)).toBe("https://asaas.com/checkoutSession/show?id=c1");
    expect(checkoutUrl("sandbox", "c1", undefined)).toContain("https://sandbox.asaas.com/");
  });
});

describe("situação lida nas cobranças do Asaas", () => {
  it("Pix pago e cartão parcelado somam o valor exato", () => {
    expect(checkoutState("c1", [pay("RECEIVED", 3600)], "3600.00").state).toBe("pago");
    expect(checkoutState("c1", Array.from({ length: 3 }, () => pay("CONFIRMED", 417.2)), 1251.6)).toEqual({ state: "pago", paid: 1251.6 });
  });
  it("cobrança de outra página nunca conta, mesmo que a API ignore o filtro", () => {
    expect(checkoutState("c1", [pay("RECEIVED", 3600, "c2"), { status: "RECEIVED", value: 3600 }], 3600).state).toBe("pendente");
  });
  it("sem pagar, faltando parcelas, valor diferente, estorno e contestação", () => {
    expect(checkoutState("c1", [], 100).state).toBe("pendente");
    expect(checkoutState("c1", [pay("CONFIRMED", 50), pay("PENDING", 50)], 100).state).toBe("pendente");
    expect(checkoutState("c1", [pay("CONFIRMED", 90)], 100).state).toBe("revisar");
    expect(checkoutState("c1", [pay("CONFIRMED", 110)], 100).state).toBe("revisar");
    expect(checkoutState("c1", [pay("REFUNDED", 50), pay("REFUNDED", 50)], 100).state).toBe("estornado");
    expect(checkoutState("c1", [pay("REFUNDED", 50), pay("CONFIRMED", 50)], 100).state).toBe("revisar");
    expect(checkoutState("c1", [pay("CHARGEBACK_REQUESTED", 100)], 100).state).toBe("revisar");
  });
});

describe("avisos do Asaas", () => {
  it("acha a página pelo checkout ou pela cobrança e ignora o resto", () => {
    expect(parseCheckoutEvent({ event: "CHECKOUT_PAID", checkout: { id: "c1" } })).toEqual({ checkoutId: "c1", hint: null });
    expect(parseCheckoutEvent({ event: "CHECKOUT_EXPIRED", checkout: { id: "c1" } })?.hint).toBe("expirado");
    expect(parseCheckoutEvent({ event: "PAYMENT_CONFIRMED", payment: { checkoutSession: "c1" } })).toEqual({ checkoutId: "c1", hint: null });
    expect(parseCheckoutEvent({ event: "PAYMENT_CONFIRMED", payment: { id: "p" } })).toBeNull();
    expect(parseCheckoutEvent({ event: "PAYMENT_CREATED", payment: { checkoutSession: "c1" } })).toBeNull();
    expect(parseCheckoutEvent({ event: "CHECKOUT_PAID", checkout: { id: "../x?y" } })).toBeNull();
    expect(parseCheckoutEvent(null)).toBeNull();
  });
});
