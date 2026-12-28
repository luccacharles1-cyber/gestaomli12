import { describe, expect, it } from "vitest";
import {
  buildNfce,
  cnpjValid,
  deliveryCanMove,
  deliveryFromMessage,
  deliveryMessage,
  emitterPendencies,
  fiscalCanMove,
  maskDocument,
  nextCheckDelaySeconds,
  providerPendencies,
  splitDiscount,
  type FiscalRule,
  type FiscalSettings,
  type SaleInput,
} from "./fiscal";

// Dados de TESTE (CNPJ/CPF fictícios com dígitos válidos; nenhuma loja real).
const settings: FiscalSettings = {
  legal_name: "Loja Teste LTDA",
  trade_name: "Loja Teste",
  cnpj: "11.222.333/0001-81",
  ie: "123456789",
  crt: 1,
  street: "Rua A",
  street_number: "10",
  complement: null,
  district: "Centro",
  city: "Cidade",
  city_ibge: "3550308",
  uf: "SP",
  cep: "01001-000",
  phone: null,
  provider: "simulado",
  environment: "homologacao",
  serie: 1,
  consumer_id_threshold: "10000.00",
  cancel_window_minutes: 30,
  pix_tpag: "17",
};
const rule: FiscalRule = {
  ncm: "85171300",
  cest: null,
  origem: 0,
  cfop: "5102",
  cst_icms: "102",
  icms_aliquota: null,
  pis_cst: "49",
  cofins_cst: "49",
  ibscbs_cst: "000",
  ibscbs_class: "000001",
  unidade: "UN",
  gtin: null,
  validated_at: "2026-12-01T00:00:00Z",
};
const rules = {
  aparelho_novo: rule,
  aparelho_seminovo: rule,
  acessorio: { ...rule, ncm: "85176299" },
};
function sale(over: Partial<SaleInput> = {}): SaleInput {
  return {
    sale: {
      id: "s1",
      status: "concluida",
      receipt_number: 42,
      items_total: "3100.00",
      discount: "100.00",
      trade_in_value: "0",
      total: "3000.00",
      created_at: "2026-12-28T12:00:00Z",
    },
    devices: [
      {
        id: "si1",
        device_id: "d1",
        price: "3000.00",
        model: "iPhone 13",
        storage: "128GB",
        color: "Preto",
        condition: "seminovo",
        imei1: "350000000000001",
        imei2: null,
        serial_number: null,
      },
    ],
    products: [
      {
        id: "p1",
        accessory_id: "a1",
        name: "Capa",
        sku: "CAPA1",
        quantity: 2,
        unit_price: "50.00",
        subtotal: "100.00",
      },
    ],
    payments: [
      { method: "pix", amount: "1000.00", installments: null },
      { method: "cartao_credito", amount: "2000.00", installments: 3 },
    ],
    client: {
      id: "c1",
      name: "Maria Souza",
      document: "529.982.247-25",
      whatsapp: "11999990000",
      email: "m@ex.com",
    },
    ...over,
  };
}
const build = (
  input: SaleInput,
  s: Partial<FiscalSettings> = {},
  opts = { identifyConsumer: false, consumerFinalConfirmed: false },
) =>
  buildNfce({ input, settings: { ...settings, ...s }, rules, accessoryRules: {}, options: opts });

describe("NFC-e: montagem e pendências", () => {
  it("monta itens, rateia o desconto, mapeia pagamentos e guarda o IMEI só nas informações do item", () => {
    const { snapshot, pendencies } = build(sale());
    expect(pendencies.filter((p) => p.blocking)).toEqual([]);
    expect(snapshot.model).toBe(65);
    expect(snapshot.totals).toEqual({ items: "3100.00", discount: "100.00", total: "3000.00" });
    expect(snapshot.items.map((i) => [i.n, i.discount, i.net])).toEqual([
      [1, "96.77", "2903.23"],
      [2, "3.23", "96.77"],
    ]);
    expect(snapshot.items[0]!.description).toBe("iPhone 13 128GB Preto");
    expect(snapshot.items[0]!.additional_info).toBe("IMEI 350000000000001");
    expect(snapshot.items[1]!.ncm).toBe("85176299");
    expect(snapshot.payments.map((p) => [p.tpag, p.amount, p.card_integration])).toEqual([
      ["17", "1000.00", "nao_integrado"],
      ["03", "2000.00", "nao_integrado"],
    ]);
    expect(snapshot.consumer).toBeNull(); // abaixo do limite da UF e sem pedido: não identifica
  });
  it("rateio fecha exatamente o desconto em centavos", () => {
    const parts = splitDiscount([3333, 3333, 3334], 100);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(100);
    expect(() => splitDiscount([100], 200)).toThrow();
  });
  it("identificação: obrigatória a partir do limite da UF, opcional abaixo; CNPJ exige confirmar consumidor final", () => {
    const sem = sale({
      client: { id: "c1", name: "Maria", document: null, whatsapp: null, email: null },
    });
    expect(
      build(sem, { consumer_id_threshold: "2000.00" }).pendencies.some(
        (p) => p.code === "documento" && p.blocking,
      ),
    ).toBe(true);
    expect(
      build(sem, { consumer_id_threshold: "5000.00" }).pendencies.some((p) => p.area === "cliente"),
    ).toBe(false);
    const comCpf = build(sale(), {}, { identifyConsumer: true, consumerFinalConfirmed: false });
    expect(comCpf.snapshot.consumer).toEqual({
      name: "Maria Souza",
      document: "52998224725",
      type: "cpf",
    });
    const cnpj = sale({
      client: {
        id: "c1",
        name: "Empresa",
        document: "11.222.333/0001-81",
        whatsapp: null,
        email: null,
      },
    });
    expect(
      build(cnpj, {}, { identifyConsumer: true, consumerFinalConfirmed: false }).pendencies.some(
        (p) => p.code === "consumidor_final",
      ),
    ).toBe(true);
    expect(
      build(cnpj, {}, { identifyConsumer: true, consumerFinalConfirmed: true }).pendencies.some(
        (p) => p.area === "cliente",
      ),
    ).toBe(false);
  });
  it("bloqueia operações que não cabem na NFC-e ou dados inconsistentes", () => {
    const codes = (i: SaleInput, s: Partial<FiscalSettings> = {}) =>
      build(i, s)
        .pendencies.filter((p) => p.blocking)
        .map((p) => p.code);
    expect(
      codes(sale({ sale: { ...sale().sale, trade_in_value: "500.00", total: "2500.00" } })),
    ).toContain("troca");
    expect(codes(sale({ sale: { ...sale().sale, status: "cancelada" } }))).toContain("status");
    const big = sale({
      sale: { ...sale().sale, items_total: "200100.00", total: "200000.00" },
      devices: [{ ...sale().devices[0]!, price: "200000.00" }],
      payments: [{ method: "dinheiro", amount: "200000.00", installments: null }],
    });
    expect(codes(big)).toContain("teto");
    expect(
      codes(sale({ payments: [{ method: "dinheiro", amount: "10.00", installments: null }] })),
    ).toContain("pagamentos");
    expect(codes(sale(), { pix_tpag: null })).toContain("pix");
  });
  it("não presume tributação: regra faltando ou não validada vira pendência (bloqueia em produção)", () => {
    const r = buildNfce({
      input: sale(),
      settings,
      rules: { acessorio: rule },
      accessoryRules: {},
      options: { identifyConsumer: false, consumerFinalConfirmed: false },
    });
    expect(
      r.pendencies.some((p) => p.code.startsWith("sem_regra:Aparelhos seminovos") && p.blocking),
    ).toBe(true);
    const naoValidada = { ...rule, validated_at: null };
    const rs = {
      aparelho_novo: naoValidada,
      aparelho_seminovo: naoValidada,
      acessorio: naoValidada,
    };
    const h = buildNfce({
      input: sale(),
      settings,
      rules: rs,
      accessoryRules: {},
      options: { identifyConsumer: false, consumerFinalConfirmed: false },
    });
    expect(h.pendencies.find((p) => p.code.startsWith("validacao"))?.blocking).toBe(false);
    const p = buildNfce({
      input: sale(),
      settings: { ...settings, environment: "producao" },
      rules: rs,
      accessoryRules: {},
      options: { identifyConsumer: false, consumerFinalConfirmed: false },
    });
    expect(p.pendencies.find((x) => x.code.startsWith("validacao"))?.blocking).toBe(true);
    const normal = buildNfce({
      input: sale(),
      settings: { ...settings, crt: 3 },
      rules,
      accessoryRules: {},
      options: { identifyConsumer: false, consumerFinalConfirmed: false },
    });
    expect(normal.pendencies.some((x) => x.code.startsWith("cst:") && x.blocking)).toBe(true);
  });
  it("emitente e provedor incompletos bloqueiam a emissão", () => {
    expect(emitterPendencies(null)[0]!.blocking).toBe(true);
    expect(
      emitterPendencies({
        ...settings,
        cnpj: "11.222.333/0001-00",
        consumer_id_threshold: null,
      }).map((p) => p.code),
    ).toEqual(["cnpj", "limite_identificacao"]);
    expect(
      providerPendencies({ ...settings, provider: null }, null, null, "2026-12-28")[0]!.code,
    ).toBe("provedor");
    expect(providerPendencies(settings, null, null, "2026-12-28")[0]!.code).toBe(
      "provedor_sem_integracao",
    );
    const needs = { token: true, certificate: true, csc: true };
    expect(
      providerPendencies(settings, { label: "X", needs }, null, "2026-12-28").map((p) => p.code),
    ).toEqual(["token", "certificado", "csc"]);
    expect(
      providerPendencies(
        settings,
        { label: "X", needs },
        {
          has_token: true,
          has_certificate: true,
          certificate_valid_until: "2026-01-01",
          has_csc: true,
        },
        "2026-12-28",
      ).map((p) => p.code),
    ).toEqual(["certificado_vencido"]);
  });
});

describe("NFC-e: status, entrega e mensagens", () => {
  it("status fiscal nunca regride; cancelada e denegada são finais", () => {
    expect(fiscalCanMove("processando", "autorizada")).toBe(true);
    expect(fiscalCanMove("autorizada", "processando")).toBe(false);
    expect(fiscalCanMove("aguardando_consulta", "processando")).toBe(true);
    expect(fiscalCanMove("rejeitada", "autorizada")).toBe(true);
    expect(fiscalCanMove("cancelada", "autorizada")).toBe(false);
    expect(fiscalCanMove("autorizada", "cancelada")).toBe(true);
  });
  it("entrega: 'entregue' só com confirmação e não volta para falha", () => {
    expect(deliveryFromMessage("sent")).toBe("aceito");
    expect(deliveryFromMessage("delivered")).toBe("entregue");
    expect(deliveryFromMessage("unknown")).toBe("processando");
    expect(deliveryCanMove("entregue", "falhou")).toBe(false);
    expect(deliveryCanMove("aceito", "falhou")).toBe(true);
  });
  it("espera progressiva limitada a 5 minutos", () => {
    expect([0, 1, 2, 10, 50].map(nextCheckDelaySeconds)).toEqual([5, 10, 20, 300, 300]);
  });
  it("mensagem sem CPF, adaptada a cliente sem nome e marcada em homologação", () => {
    const m = deliveryMessage({
      clientName: "Maria Souza",
      storeName: "Loja Teste",
      saleNumber: 42,
      totalCents: 300000,
      link: "https://x/nf/abc",
      homologation: false,
    });
    expect(m).toContain("Olá, Maria!");
    expect(m).toContain("Venda: nº 42");
    expect(m).toMatch(/Valor: R\$\s3\.000,00/);
    const h = deliveryMessage({
      clientName: null,
      storeName: "Loja",
      saleNumber: null,
      totalCents: 100,
      link: "L",
      homologation: true,
    });
    expect(h.startsWith("[TESTE — HOMOLOGAÇÃO, SEM VALOR FISCAL]\nOlá! Sua nota")).toBe(true);
  });
  it("documentos mascarados e CNPJ validado", () => {
    expect(maskDocument("52998224725")).toBe("***.982.247-**");
    expect(cnpjValid("11222333000181")).toBe(true);
    expect(cnpjValid("11222333000180")).toBe(false);
  });
});
