import { describe, expect, it } from "vitest";
import { mapPaymentName, mapRemoteSale, remoteDateToIso, type MpInvLite } from "./mercado-phone-import";

const inv = new Map<number, MpInvLite>([
  [11644635, { id: 11644635, imei: "358019941196568", imei2: "358019941150565", serialNumber: null, aparelhoDescricao: "IPHONE 15", nome: null, descricao: null, custo: 3000 }],
  [904632, { id: 904632, imei: null, imei2: null, serialNumber: null, aparelhoDescricao: "PELICULA 3D FOSCA", nome: null, descricao: null, custo: 2 }],
  [777, { id: 777, imei: "356666666666661", imei2: null, serialNumber: null, aparelhoDescricao: "IPHONE 11", nome: null, descricao: null }],
]);
// Formato real lido em GET /api/v1/sales?include_payments=true
const sale = {
  id: 9827613, dataVenda: "2026-11-28 12:17:00", status: "concluido", totalVenda: 4060, vendedorNome: "Lucca",
  cliente: { nome: "Cliente Exemplo", cpf: "123.456.789-00", telefone: "(31) 99999-1111", email: null },
  itens: [{ produtoId: 11644635, quantidade: 1, valorUnitario: 4000, desconto: 100, valorTotal: 3900 }, { produtoId: 904632, quantidade: 2, valorUnitario: 80, desconto: 0, valorTotal: 160 }],
  pagamentos: [
    { formaPagamentoDescricao: "PIX", valor: 860, parcela: null, produtoId: null },
    { formaPagamentoDescricao: "CARTAO DE CREDITO", valor: 2000, parcela: 6, produtoId: null },
    { formaPagamentoDescricao: "APARELHO", valor: 1200, parcela: null, produtoId: 777 },
  ],
};

describe("venda do Mercado Phone → Gestão MLI", () => {
  it("converte itens (aparelho pelo IMEI, produto pelo id), desconto, pagamentos, troca e cliente", () => {
    const r = mapRemoteSale(sale, inv);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.payload).toMatchObject({
      remote_id: 9827613, sold_at: "2026-11-28T12:17:00-03:00", total: 4060, discount: 100,
      client: { name: "Cliente Exemplo", document: "12345678900", phone: "(31) 99999-1111" },
      items: [
        { kind: "device", ref: "mp:11644635", name: "IPHONE 15", imei1: "358019941196568", quantity: 1, unit_price: 4000, cost: 3000 },
        { kind: "product", ref: "mp:904632", name: "PELICULA 3D FOSCA", quantity: 2, unit_price: 80 },
      ],
      payments: [{ method: "pix", amount: 860, installments: null }, { method: "cartao_credito", amount: 2000, installments: 6 }],
      trade_in: { ref: "mp:777", model: "IPHONE 11", imei1: "356666666666661", value: 1200 },
    });
    expect(r.payload.notes).toContain("venda nº 9827613");
  });
  it("ignora vendas não concluídas e recusa aparelho com valor zerado", () => {
    expect(mapRemoteSale({ ...sale, status: "cancelado" }, inv).kind).toBe("ignore");
    const z = mapRemoteSale({ ...sale, itens: [{ produtoId: 11644635, quantidade: 1, valorUnitario: 0 }] }, inv);
    expect(z).toMatchObject({ kind: "error" });
  });
  it("brinde (produto com valor 0) não vira item e fica nas observações", () => {
    const r = mapRemoteSale({ ...sale, totalVenda: 3900, itens: [sale.itens[0]!, { produtoId: 904632, quantidade: 1, valorUnitario: 0 }], pagamentos: [{ formaPagamentoDescricao: "PIX", valor: 3900 }] }, inv);
    expect(r.kind === "ok" && r.payload.items).toHaveLength(1);
    expect(r.kind === "ok" && r.payload.notes).toMatch(/Brindes sem valor: 1x PELICULA 3D FOSCA/);
  });
  it("desconto dado no total da venda", () => {
    const r = mapRemoteSale({ ...sale, totalVenda: 4000, itens: sale.itens.map((i) => ({ ...i, desconto: 0 })), pagamentos: [{ formaPagamentoDescricao: "PIX", valor: 4000 }] }, inv);
    expect(r.kind === "ok" && r.payload.discount).toBe(160);
  });
  it("formas de pagamento", () => {
    expect(["PIX", "DINHEIRO", "CARTAO DE CREDITO", "Cartão de Débito", "APARELHO", "INFINITY", "LEANSPAY"].map(mapPaymentName))
      .toEqual(["pix", "dinheiro", "cartao_credito", "cartao_debito", "trade_in", "outro", "outro"]);
  });
  it("financeira (INFINITY) entra como 'Outro' e o nome vai nas observações", () => {
    const r = mapRemoteSale({ ...sale, totalVenda: 4060, pagamentos: [{ formaPagamentoDescricao: "INFINITY", valor: 4060, parcela: 12 }] }, inv);
    expect(r.kind === "ok" && r.payload.payments[0]).toEqual({ method: "outro", amount: 4060, installments: 12 });
    expect(r.kind === "ok" && r.payload.notes).toMatch(/INFINITY/);
  });
  it("pagamentos maiores que o total são recusados; data local preservada", () => {
    expect(mapRemoteSale({ ...sale, pagamentos: [{ formaPagamentoDescricao: "PIX", valor: 99999 }] }, inv).kind).toBe("error");
    expect(remoteDateToIso("2026-11-27 21:19:00")).toBe("2026-11-27T21:19:00-03:00");
  });
});
