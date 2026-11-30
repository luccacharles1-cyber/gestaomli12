import { describe, expect, it } from "vitest";
import {
  MP_HISTORY_COLUMNS, classifyHistorySales, groupHistorySales, historyPayload, parseDate, parseHistorySheet, parseImei, parseMoneyCents, phoneKey,
  type PreviewResult,
} from "./sale-history";

// Dados fictícios no formato exportado pelo Mercado Phone (uma linha por item; a última é o total).
type Row = Partial<Record<(typeof MP_HISTORY_COLUMNS)[number], unknown>>;
const base: Row = { Cliente: "MARIA TESTE", Telefone: "(31) 90000-0001", "Data Venda": "27/11/2026", "Tipo Venda": "Trafego Pago", Status: "concluido", "Canal Venda": "WhatsApp loja", "Desconto (R$)": 0, Vendedor: "VENDEDOR A", "Data Entrada": "20/11/2026" };
const phone = (imei: number, price: string, extra: Row = {}): Row => ({ ...base, "Tipo Produto": "Celular", Aparelho: "IPHONE 15 PRO MAX", IMEI: imei, "Estado Produto": "SEMINOVO", "Valor (R$)": price, "Saúde Bateria": 88, ...extra });
const product = (name: string, price: string, extra: Row = {}): Row => ({ ...base, "Tipo Produto": "Acessorios", Aparelho: name, "Valor (R$)": price, ...extra });
const sheet = (rows: Row[], total?: string) => [
  [...MP_HISTORY_COLUMNS],
  ...rows.map((r) => MP_HISTORY_COLUMNS.map((c) => r[c] ?? null)),
  ...(total ? [MP_HISTORY_COLUMNS.map((c) => (c === "Cliente" ? "TOTAL" : c === "Valor (R$)" ? total : c === "Desconto (R$)" ? "0,00" : null))] : []),
];
const ok = (rows: unknown[][]) => { const p = parseHistorySheet(rows); if (!p.ok) throw new Error(p.error); return p; };
const noPreview = (n: number): PreviewResult[] => Array.from({ length: n }, (_, index) => ({ index, fingerprint: "", duplicate: false, imeis_sold_in_gestao: [], imeis_in_history: [], imeis_in_stock: [], client_matches: 0 }));

describe("leitura dos campos", () => {
  it("lê valores em reais no formato do Mercado Phone", () => {
    expect(parseMoneyCents("3.950,00")).toBe(395000);
    expect(parseMoneyCents("150,00")).toBe(15000);
    expect(parseMoneyCents("346.985,00")).toBe(34698500);
    expect(parseMoneyCents(0)).toBe(0);
    expect(parseMoneyCents("R$ 1.234,5")).toBe(123450);
    expect(parseMoneyCents("abc")).toBeNull();
  });
  it("lê datas dd/mm/aaaa e número de série do Excel, recusando datas impossíveis", () => {
    expect(parseDate("30/11/2026")).toBe("2026-11-30");
    expect(parseDate(46356)).toBe("2026-11-30");
    expect(parseDate("31/02/2026")).toBeNull();
  });
  it("lê IMEI numérico do Excel com os 15 dígitos e marca IMEI inválido", () => {
    expect(parseImei(359000000000209)).toEqual({ imei: "359000000000209", invalid: false });
    expect(parseImei("35900000000020")).toEqual({ imei: null, invalid: true });
    expect(parseImei(null)).toEqual({ imei: null, invalid: false });
  });
  it("normaliza telefone como o banco (55 + DDD + 8 dígitos)", () => {
    expect(phoneKey("(31) 98103-0000")).toBe("553181030000");
    expect(phoneKey("553181030000")).toBe("553181030000");
    expect(phoneKey("")).toBeNull();
  });
});

describe("planilha", () => {
  it("recusa arquivo fora do formato exportado", () => {
    const p = parseHistorySheet([["Nome", "Valor"], ["x", "1"]]);
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.error).toContain("Mercado Phone");
  });
  it("separa a linha de total e confere com a soma das vendas", () => {
    const p = ok(sheet([phone(359000000000209, "3.950,00"), product("CAPA", "50,00")], "4.000,00"));
    expect(p.sheetTotalCents).toBe(400000);
    expect(p.lines).toHaveLength(2);
    expect(p.ignored).toEqual([{ line: 4, reason: "Linha de total da planilha" }]);
    const sales = groupHistorySales(p.lines);
    expect(sales.reduce((s, x) => s + x.totalCents, 0)).toBe(p.sheetTotalCents);
  });
  it("ignora status diferente de concluído e aponta linhas ilegíveis", () => {
    const p = ok(sheet([product("CAPA", "10,00", { Status: "cancelado" }), product("CABO", "1,2,3"), product("PELICULA", "5,00")]));
    expect(p.lines).toHaveLength(1);
    expect(p.ignored[0]!.reason).toContain("cancelado");
    expect(p.invalid).toEqual([{ line: 3, reason: "valor ilegível" }]);
  });
});

describe("agrupamento em vendas", () => {
  it("junta as linhas da mesma venda mesmo fora de ordem e soma os itens", () => {
    const other = { Cliente: "JOAO TESTE", Telefone: "(31) 90000-0002" };
    const sales = groupHistorySales(ok(sheet([product("CAPA", "70,00"), product("CAPA", "30,00", other), phone(359000000000209, "4.240,00"), product("CABO", "0,00")])).lines);
    expect(sales).toHaveLength(2);
    const maria = sales.find((s) => s.client === "MARIA TESTE")!;
    expect(maria.lines).toEqual([2, 4, 5]);
    expect(maria.totalCents).toBe(431000);
    expect(maria.devices).toBe(1);
    expect(maria.reasons).toEqual([]);
  });
  it("linhas idênticas sem IMEI viram quantidade e ficam anotadas", () => {
    const [s] = groupHistorySales(ok(sheet([product("CAPA SPACE", "30,00"), product("CAPA SPACE", "30,00"), phone(359000000000209, "1.000,00")])).lines);
    expect(s!.items.find((i) => i.description === "CAPA SPACE")!.quantity).toBe(2);
    expect(s!.totalCents).toBe(106000);
    expect(s!.notes.join(" ")).toContain("idêntica");
  });
  it("pede revisão com dois aparelhos, IMEI repetido em outra venda e aparelho sem IMEI", () => {
    const two = groupHistorySales(ok(sheet([phone(359000000000209, "3.950,00"), phone(351000000000119, "3.950,00")])).lines)[0]!;
    expect(two.reasons.join(" ")).toContain("2 aparelhos");
    const rep = groupHistorySales(ok(sheet([phone(356000000000393, "6.700,00"), phone(356000000000393, "6.700,00", { Cliente: "OUTRO", Telefone: "", "Data Venda": "13/11/2026" })])).lines);
    expect(rep.every((s) => s.reasons.some((r) => r.includes("outra venda da planilha")))).toBe(true);
    const noImei = groupHistorySales(ok(sheet([{ ...phone(0, "8.800,00"), IMEI: null, Aparelho: "IPHONE 18 PRO" }])).lines)[0]!;
    expect(noImei.reasons.join(" ")).toContain("sem IMEI");
  });
  it("mesmo cliente e data com 'Tipo Venda' diferente fica em revisão nas duas vendas", () => {
    const sales = groupHistorySales(ok(sheet([phone(359000000000209, "1.000,00"), phone(351000000000119, "900,00", { "Tipo Venda": "Cliente Recorrente" })])).lines);
    expect(sales).toHaveLength(2);
    expect(sales.every((s) => s.reasons.some((r) => r.includes("Mesmo cliente e data")))).toBe(true);
  });
  it("aparelho marcado como acessório entra como aparelho pelo IMEI", () => {
    const [s] = groupHistorySales(ok(sheet([phone(354000000000168, "4.400,00", { "Tipo Produto": "Acessorios" })])).lines);
    expect(s!.items[0]!.kind).toBe("aparelho");
    expect(s!.notes.join(" ")).toContain("entra como aparelho");
  });
});

describe("classificação com a conferência do banco", () => {
  const sales = groupHistorySales(ok(sheet([phone(359000000000209, "3.950,00"), product("CAPA", "10,00", { Cliente: "JOAO", Telefone: "" }), phone(352000000000692, "4.240,00", { Cliente: "ANA", Telefone: "" })])).lines);
  it("separa prontas, duplicadas e revisão", () => {
    const pv = noPreview(sales.length);
    const iAna = sales.findIndex((s) => s.client === "ANA");
    const iJoao = sales.findIndex((s) => s.client === "JOAO");
    pv[iAna] = { ...pv[iAna]!, imeis_in_stock: [{ imei: "352000000000692", status: "disponivel" }] };
    pv[iJoao] = { ...pv[iJoao]!, duplicate: true };
    const c = classifyHistorySales(sales, pv);
    expect(c.find((s) => s.client === "MARIA TESTE")!.group).toBe("pronta");
    expect(c.find((s) => s.client === "JOAO")!.group).toBe("duplicada");
    const ana = c.find((s) => s.client === "ANA")!;
    expect(ana.group).toBe("revisao");
    expect(ana.reasons.join(" ")).toContain('"disponível"');
    expect(ana.reasons.join(" ")).not.toMatch(/\d{15}/); // IMEI só pelo final
  });
  it("IMEI já vendido no Gestão conta como duplicada", () => {
    const pv = noPreview(sales.length).map((p) => ({ ...p, imeis_sold_in_gestao: ["359000000000209"] }));
    expect(classifyHistorySales(sales, pv).every((s) => s.group === "duplicada")).toBe(true);
  });
});

describe("formato enviado ao banco", () => {
  it("leva valores com duas casas, linhas de origem e nota de revisão", () => {
    const [s] = groupHistorySales(ok(sheet([phone(359000000000209, "3.950,00"), product("CAPA", "70,50")])).lines);
    const p = historyPayload(s!, "Conferido");
    expect(p).toMatchObject({ sold_on: "2026-11-27", client_name: "MARIA TESTE", payment_method: null, discount: "0.00", review_note: "Conferido" });
    expect(p.items).toEqual([
      expect.objectContaining({ kind: "aparelho", imei: "359000000000209", unit_price: "3950.00", quantity: 1, lines: [2], battery_health: 88 }),
      expect.objectContaining({ kind: "produto", imei: null, unit_price: "70.50", lines: [3] }),
    ]);
  });
});
