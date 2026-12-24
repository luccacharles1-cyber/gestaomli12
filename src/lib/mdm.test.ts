import { describe, expect, it } from "vitest";
import { cancelDate, capacity, changePreview, isContractable, missingContact, pricePerDeviceCents, nextStepText, termsReady, validDocument, visiblePlans, type MdmPlan } from "./mdm";
import { mdmVendor, parseEvent, paymentConfig, verifySignature } from "./mdm-provider.server";

const plan = (o: Partial<MdmPlan>): MdmPlan => ({
  id: o.id ?? "p", name: o.name ?? "Plano", device_limit: "device_limit" in o ? o.device_limit! : 10,
  monthly_price: "monthly_price" in o ? o.monthly_price! : "99.00", description: null,
  benefits: [], is_custom: o.is_custom ?? false, recommended: false, active: o.active ?? true, sort: o.sort ?? 0,
});
const sub = { status: "ativa" as const, device_limit: 10, monthly_price: "99.00", devices_enrolled: 8 as number | null };

describe("planos e termos", () => {
  it("mostra planos ativos por capacidade; sem capacidade por último; sem preço só se for 'consultar valor'", () => {
    const list = visiblePlans([
      plan({ id: "c", is_custom: true, device_limit: null, monthly_price: null }),
      plan({ id: "100", is_custom: true, device_limit: 100, monthly_price: null }),
      plan({ id: "50", device_limit: 50 }), plan({ id: "10", device_limit: 10 }),
      plan({ id: "off", active: false }), plan({ id: "sem-preco", monthly_price: null }),
    ]);
    expect(list.map((p) => p.id)).toEqual(["10", "50", "100", "c"]);
    expect(list.filter(isContractable).map((p) => p.id)).toEqual(["10", "50"]);
  });
  it("valor por aparelho = mensalidade ÷ aparelhos, em centavos", () => {
    expect(pricePerDeviceCents({ monthly_price: "99.00", device_limit: 10 })).toBe(990);
    expect(pricePerDeviceCents({ monthly_price: "100.00", device_limit: 3 })).toBe(3333);
    expect(pricePerDeviceCents({ monthly_price: null, device_limit: 10 })).toBeNull();
    expect(pricePerDeviceCents({ monthly_price: "99.00", device_limit: null })).toBeNull();
  });
  it("sem termos publicados não há contratação", () => {
    expect(termsReady({ terms_text: "  ", terms_version: "v1" })).toBe(false);
    expect(termsReady({ terms_text: "Texto", terms_version: "" })).toBe(false);
    expect(termsReady({ terms_text: "Texto", terms_version: "v1" })).toBe(true);
  });
});

describe("capacidade", () => {
  it("sem dado confiável não inventa número", () => {
    expect(capacity({ device_limit: 10, devices_enrolled: null, devices_source: null, devices_synced_at: null })).toEqual({ known: false, limit: 10 });
  });
  it("calcula vagas e excesso", () => {
    const c = capacity({ device_limit: 10, devices_enrolled: 12, devices_source: "fornecedor", devices_synced_at: "2026-12-24T10:00:00Z" });
    expect(c).toMatchObject({ known: true, used: 12, free: 0, over: true, pct: 100 });
    expect(capacity({ device_limit: 25, devices_enrolled: 5, devices_source: "administrador", devices_synced_at: null })).toMatchObject({ free: 20, pct: 20, over: false });
  });
});

describe("mudança de plano", () => {
  it("aumento mostra novo valor e diferença", () => {
    const pv = changePreview(sub, plan({ device_limit: 25, monthly_price: "199.00" }));
    expect(pv).toMatchObject({ ok: true, kind: "aumento", toLimit: 25, toPrice: 199, diff: 100 });
  });
  it("redução abaixo dos aparelhos vinculados é recusada", () => {
    const pv = changePreview(sub, plan({ device_limit: 5, monthly_price: "59.00" }));
    expect(pv.ok).toBe(false);
  });
  it("redução sem contagem sincronizada avisa que a equipe confere", () => {
    const pv = changePreview({ ...sub, devices_enrolled: null }, plan({ device_limit: 5, monthly_price: "59.00" }));
    expect(pv).toMatchObject({ ok: true, kind: "reducao" });
    expect(pv.ok && pv.warning).toBeTruthy();
  });
  it("só com assinatura ativa, plano com capacidade diferente e não personalizado", () => {
    expect(changePreview({ ...sub, status: "aguardando_ativacao" as never }, plan({ device_limit: 25 })).ok).toBe(false);
    expect(changePreview(sub, plan({ device_limit: 10 })).ok).toBe(false);
    expect(changePreview(sub, plan({ is_custom: true, device_limit: null, monthly_price: null })).ok).toBe(false);
  });
});

describe("cancelamento e contratação", () => {
  it("data prevista: próxima cobrança, senão hoje + aviso", () => {
    expect(cancelDate({ next_charge_date: "2027-01-10" }, 30, "2026-12-24")).toBe("2027-01-10");
    expect(cancelDate({ next_charge_date: null }, 30, "2026-12-24")).toBe("2027-01-23");
  });
  it("pede só os dados que faltam no cadastro", () => {
    expect(missingContact({ legal_name: "Loja LTDA", document: "12.345.678/0001-90", email: "a@b.c", phone: null })).toEqual(["responsavel", "telefone"]);
    expect(validDocument("123.456.789-01")).toBe(true);
    expect(validDocument("123")).toBe(false);
  });
  it("texto de próximo passo nunca diz que está ativo antes da ativação", () => {
    expect(nextStepText({ status: "aguardando_pagamento", payment_mode: "provedor", cancel_effective_date: null })).toMatch(/não confirma o pagamento/);
    expect(nextStepText({ status: "aguardando_ativacao", payment_mode: "manual", cancel_effective_date: null })).toMatch(/fica ativa quando/);
  });
});

describe("integrações", () => {
  it("sem configuração: webhook e checkout desligados, sem fornecedor", () => {
    expect(paymentConfig({})).toMatchObject({ webhookReady: false, checkoutReady: false });
    expect(paymentConfig({ MDM_PAYMENT_PROVIDER: "x", MDM_PAYMENT_WEBHOOK_SECRET: "s" })).toMatchObject({ webhookReady: true, checkoutReady: false });
    expect(mdmVendor({ MDM_VENDOR: "qualquer", MDM_VENDOR_API_KEY: "k" })).toBeNull();
  });
  it("assinatura HMAC do webhook", async () => {
    const body = '{"a":1}';
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("segredo"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(await verifySignature(body, `sha256=${sig}`, "segredo")).toBe(true);
    expect(await verifySignature(body + " ", `sha256=${sig}`, "segredo")).toBe(false);
    expect(await verifySignature(body, `sha256=${sig}`, "outro")).toBe(false);
    expect(await verifySignature(body, null, "segredo")).toBe(false);
  });
  it("evento normalizado: exige id, pagamento, data, status e referência", () => {
    const ok = { event_id: "e1", payment_id: "p1", occurred_at: "2026-12-24T10:00:00Z", status: "pago", subscription_ref: "s1", period_end: "2027-01-24" };
    expect(parseEvent(ok)).toMatchObject({ event_id: "e1", status: "pago" });
    expect(parseEvent({ ...ok, status: "aprovado" })).toBeNull();
    expect(parseEvent({ ...ok, subscription_ref: undefined })).toBeNull();
    expect(parseEvent({ ...ok, occurred_at: "ontem" })).toBeNull();
    expect(parseEvent({ ...ok, period_end: "24/01/2027" })).toBeNull();
  });
});
