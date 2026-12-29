import { describe, expect, it, vi } from "vitest";
import { tokenMatches, hashToken } from "./asaas.server";
import { MDM_ASAAS_EVENTS, billingData, checkoutBody, checkoutState, checkoutUrl, ensureCustomer, mdmAsaas, parseCheckoutEvent } from "./mdm-asaas.server";
import { expiryNotice, hasAccess, validTaxId } from "./mdm";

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
    const id = "evt_1";
    expect(parseCheckoutEvent({ id, event: "CHECKOUT_PAID", checkout: { id: "c1" } })).toEqual({ eventId: id, type: "CHECKOUT_PAID", checkoutId: "c1", paymentId: null, hint: null });
    expect(parseCheckoutEvent({ id, event: "CHECKOUT_EXPIRED", checkout: { id: "c1" } })?.hint).toBe("expirado");
    expect(parseCheckoutEvent({ id, event: "PAYMENT_CONFIRMED", payment: { id: "p", checkoutSession: "c1" } })).toMatchObject({ checkoutId: "c1", paymentId: "p" });
    expect(parseCheckoutEvent({ id, event: "PAYMENT_PARTIALLY_REFUNDED", payment: { checkoutSession: "c1" } })?.hint).toBe("revisar");
    expect(parseCheckoutEvent({ event: "CHECKOUT_PAID", checkout: { id: "c1" } })).toBeNull(); // sem id não há como evitar repetição
    expect(parseCheckoutEvent({ id, event: "PAYMENT_CONFIRMED", payment: { id: "p" } })).toBeNull();
    expect(parseCheckoutEvent({ id, event: "PAYMENT_CREATED", payment: { checkoutSession: "c1" } })).toBeNull();
    expect(parseCheckoutEvent({ id, event: "constructor", checkout: { id: "c1" } })).toBeNull();
    expect(parseCheckoutEvent({ id, event: "CHECKOUT_PAID", checkout: { id: "../x?y" } })).toBeNull();
    expect(parseCheckoutEvent(null)).toBeNull();
  });
  it("trata confirmação, atraso, cancelamento, estorno e contestação", () => {
    for (const e of ["PAYMENT_CONFIRMED", "PAYMENT_RECEIVED", "PAYMENT_OVERDUE", "PAYMENT_DELETED", "CHECKOUT_CANCELED", "PAYMENT_REFUNDED", "PAYMENT_CHARGEBACK_REQUESTED"]) expect(MDM_ASAAS_EVENTS).toContain(e);
  });
});

describe("dados de cobrança e cliente no Asaas", () => {
  const contact = { responsavel: "Ana", razao_social: "Loja LTDA", documento: "11.222.333/0001-81", email: "a@b.com", telefone: "+55 (31) 99999-0000" };
  it("valida CPF e CNPJ pelos dígitos e exige os demais dados", () => {
    expect([validTaxId("529.982.247-25"), validTaxId("11222333000181"), validTaxId("52998224724"), validTaxId("11111111111"), validTaxId("")]).toEqual([true, true, false, false, false]);
    expect(billingData(contact)).toEqual({ name: "Loja LTDA", document: "11222333000181", email: "a@b.com", phone: "31999990000" });
    expect(() => billingData({ ...contact, documento: "123" })).toThrow(/CPF ou CNPJ/);
    expect(() => billingData({ ...contact, email: "x" })).toThrow(/e-mail/);
    expect(() => billingData({ ...contact, telefone: "999" })).toThrow(/DDD/);
  });
  const db = (row: unknown) => {
    const saved: Record<string, unknown>[] = [];
    const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: row, error: null }), upsert: async (r: Record<string, unknown>) => { saved.push(r); return { error: null }; } };
    return { saved, from: () => q };
  };
  const conta = (reply: (m: string, path: string) => unknown) => {
    const calls: string[] = [];
    const f = vi.fn(async (url: string, init: RequestInit) => {
      const path = String(url).replace(/^.*\/v3/, "");
      calls.push(`${init.method} ${path.split("?")[0]}`);
      return Response.json(reply(init.method!, path));
    });
    return { calls, a: mdmAsaas({ MDM_ASAAS_API_KEY: "$aact_hmlg_x" }, f as unknown as typeof fetch)! };
  };
  it("procura antes de criar e guarda sem o CPF/CNPJ", async () => {
    const { a, calls } = conta((m) => (m === "GET" ? { data: [] } : { id: "cus_1" }));
    const d = db(null);
    expect(await ensureCustomer(a, "s1", billingData(contact), d)).toBe("cus_1");
    expect(calls).toEqual(["GET /customers", "POST /customers"]);
    expect(JSON.stringify(d.saved)).not.toContain("11222333000181");
  });
  it("tempo esgotado antes: acha o que já existe e não duplica", async () => {
    const { a, calls } = conta((m) => (m === "GET" ? { data: [{ id: "cus_1" }] } : { id: "cus_1" }));
    expect(await ensureCustomer(a, "s1", billingData(contact), db(null))).toBe("cus_1");
    expect(calls).toEqual(["GET /customers", "PUT /customers/cus_1"]);
  });
  it("reaproveita o vínculo e só atualiza se os dados mudaram", async () => {
    const first = db(null);
    const c = conta((m) => (m === "GET" ? { data: [] } : { id: "cus_1" }));
    await ensureCustomer(c.a, "s1", billingData(contact), first);
    const same = conta(() => ({ id: "cus_1" }));
    await ensureCustomer(same.a, "s1", billingData(contact), db(first.saved[0]));
    expect(same.calls).toEqual(["GET /customers/cus_1"]);
    const changed = conta(() => ({ id: "cus_1" }));
    await ensureCustomer(changed.a, "s1", billingData({ ...contact, email: "novo@b.com" }), db(first.saved[0]));
    expect(changed.calls).toEqual(["GET /customers/cus_1", "PUT /customers/cus_1"]);
  });
});

describe("acesso e validade", () => {
  it("a dashboard só abre com pagamento confirmado", () => {
    expect((["iniciada", "solicitada", "aguardando_pagamento", "recusada", "cancelada"] as const).some((status) => hasAccess({ status }))).toBe(false);
    expect((["aguardando_ativacao", "ativa", "cancelamento_solicitado"] as const).every((status) => hasAccess({ status }))).toBe(true);
  });
  it("avisa o vencimento sem falar em bloqueio automático", () => {
    const s = { status: "ativa" as const, term_months: 12, next_charge_date: "2027-01-20" };
    expect(expiryNotice(s, "2026-12-01")).toBeNull();
    expect(expiryNotice(s, "2027-01-10")).toMatch(/vencem em 20\/01\/2027 \(10 dias\)/);
    expect(expiryNotice(s, "2027-01-21")).toMatch(/venceram.*Nenhum aparelho é bloqueado/);
  });
});
