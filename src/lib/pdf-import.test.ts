import { describe, expect, it } from "vitest";
import {
  balanceAfter,
  buildTable,
  detectSalesLayout,
  guessMapping,
  parseMpProduct,
  parseSalesReceipts,
  salePayload,
  salesFromTable,
  SALES_FIELDS,
  STOCK_FIELDS,
  stockFromTable,
  stockPayload,
  type PdfPage,
} from "./pdf-import";
import { itemsToLines, type TextItem } from "./pdf-lines";

// Monta uma página a partir de linhas [y, [[x, texto], ...]] como o leitor de PDF entrega.
function page(n: number, rows: Array<[number, Array<[number, string]>]>): PdfPage {
  const items: TextItem[] = rows.flatMap(([y, cells]) =>
    cells.map(([x, str]) => ({ str, x, y, w: str.length * 4.5, h: 8 })),
  );
  const lines = itemsToLines(n, items);
  return {
    page: n,
    lines,
    source: "texto",
    confidence: null,
    chars: items.reduce((t, i) => t + i.str.length, 0),
  };
}

// Recibo A4 do Mercado Phone (dados fictícios, mesmo layout do arquivo real: código e valores no meio da descrição).
const A4 = page(1, [
  [10, [[36, "RECIBO DE LOJA TESTE OS PRODUTOS E/OU SERVIÇOS CONSTANTES NO PEDIDO"]]],
  [
    20,
    [
      [36, "Data de recebimento"],
      [200, "Recibo da venda: MP0001234567"],
    ],
  ],
  [40, [[36, "15/11/2026"]]],
  [50, [[36, "VENDEDOR: MARIA"]]],
  [
    70,
    [
      [36, "Nome/Razão social"],
      [200, "Telefone"],
      [300, "CPF"],
      [400, "E-mail"],
    ],
  ],
  [
    80,
    [
      [36, "JOAO DA SILVA"],
      [200, "(31) 99999-0000"],
      [300, "000.000.000-00"],
    ],
  ],
  [100, [[36, "DADOS DO PRODUTO"]]],
  [
    110,
    [
      [46, "Cód"],
      [183, "Produto"],
      [329, "Qtd"],
      [360, "Valor Unitário"],
      [444, "Desconto"],
      [510, "Valor Total"],
    ],
  ],
  [120, [[76, "Celular - IPHONE 15 - IMEI: 351234567890123 - SEMINOVO -"]]],
  [
    130,
    [
      [36, "11112222 256GB - AZUL - ABC123XYZ9 - Id: 11112222 - Saúde"],
      [341, "1"],
      [378, "R$ 3.500,00"],
      [444, "R$ 100,00"],
      [515, "R$ 3.400,00"],
    ],
  ],
  [140, [[76, "bateria: 88 - Ciclo bateria: 300 - APPLE"]]],
  [150, [[76, "CARREGADOR - CABO USB-C - Id:"]]],
  [
    160,
    [
      [36, "33334444"],
      [341, "2"],
      [389, "R$ 50,00"],
      [487, "R$"],
      [527, "R$ 100,00"],
    ],
  ],
  [170, [[76, "33334444 - MARCA"]]],
  [
    180,
    [
      [36, "55556666 Acessorios - PELICULA - Id: 55556666"],
      [341, "1"],
      [412, "R$"],
      [487, "R$"],
      [549, "R$"],
    ],
  ],
  [
    190,
    [
      [327, "Total"],
      [378, "R$ 3.600,00"],
      [444, "R$ 100,00"],
      [515, "R$ 3.500,00"],
    ],
  ],
  [200, [[36, "PAGAMENTO"]]],
  [
    210,
    [
      [36, "Forma de Pagamento"],
      [200, "Detalhes"],
      [400, "Valor Pago"],
      [500, "Parcelas"],
    ],
  ],
  [
    220,
    [
      [36, "CARTAO DE CREDITO"],
      [471, "R$ 3.000,00"],
      [537, "10"],
    ],
  ],
  [
    230,
    [
      [36, "PIX"],
      [482, "R$ 500,00"],
    ],
  ],
  [
    240,
    [
      [327, "Total"],
      [482, "R$ 3.500,00"],
    ],
  ],
  [250, [[36, "OBSERVAÇÃO"]]],
]);

// Cupom do Mercado Phone (dados fictícios; forma de pagamento quebrada com o valor no meio).
const CUPOM = page(1, [
  [10, [[11, "Nº 7654321"]]],
  [20, [[11, "Vendedor(a): JOSE"]]],
  [30, [[11, "Data da venda: 03/11/2026"]]],
  [40, [[11, "DADOS DO CLIENTE"]]],
  [50, [[11, "Cliente: ANA SOUZA"]]],
  [60, [[11, "PRODUTOS"]]],
  [
    70,
    [
      [11, "Produto Qtd"],
      [88, "Valor Desconto"],
      [170, "Total"],
    ],
  ],
  [80, [[11, "Celular - IPHONE 13 - IMEI: 359876543210987 -"]]],
  [90, [[11, "NOVO - 128GB - BRANCO - Id: 999 - APPLE"]]],
  [
    100,
    [
      [20, "1"],
      [60, "2.900,00"],
      [150, "2.900,00"],
    ],
  ],
  [110, [[11, "Acessorios - CAPA SILICONE - Id:"]]],
  [120, [[11, "8888888"]]],
  [
    130,
    [
      [20, "1"],
      [60, "60,00"],
      [150, "60,00"],
    ],
  ],
  [
    140,
    [
      [114, "Total (R$):"],
      [158, "2.960,00"],
    ],
  ],
  [150, [[11, "PAGAMENTO"]]],
  [
    160,
    [
      [11, "Forma de pagamento"],
      [110, "Valor (R$) Parcela"],
    ],
  ],
  [170, [[13, "CARTAO DE"]]],
  [
    180,
    [
      [115, "2.900,00"],
      [166, "3"],
    ],
  ],
  [190, [[13, "CREDITO"]]],
  [
    200,
    [
      [13, "PIX"],
      [126, "60,00"],
    ],
  ],
  [210, [[24, "___________________"]]],
]);

describe("PDF de vendas do Mercado Phone", () => {
  it("lê o recibo A4: itens no meio da descrição, desconto, pagamentos e ID da venda", () => {
    expect(detectSalesLayout([A4])).toBe("mp_recibo");
    const [s] = parseSalesReceipts([A4], "mp_recibo");
    expect(s).toMatchObject({
      sourceId: "1234567",
      soldOn: "2026-11-15",
      client: "JOAO DA SILVA",
      phone: "(31) 99999-0000",
      seller: "MARIA",
    });
    expect(s!.items).toHaveLength(3);
    expect(s!.items[0]).toMatchObject({
      kind: "aparelho",
      imei: "351234567890123",
      condition: "seminovo",
      battery: 88,
      quantity: 1,
      unitCents: 350000,
      discountCents: 10000,
    });
    expect(s!.items[0]!.description).toContain("bateria: 88");
    expect(s!.items[1]).toMatchObject({ kind: "produto", quantity: 2, unitCents: 5000 });
    expect(s!.items[1]!.description).toBe("CARREGADOR - CABO USB-C - Id: 33334444 - MARCA");
    expect(s!.items[2]).toMatchObject({ unitCents: 0 });
    expect(s).toMatchObject({
      grossCents: 360000,
      discountCents: 10000,
      netCents: 350000,
      declaredTotalCents: 350000,
      reasons: [],
    });
    expect(s!.payments).toEqual([
      { method: "CARTAO DE CREDITO", amountCents: 300000, installments: 10 },
      { method: "PIX", amountCents: 50000, installments: null },
    ]);
    expect(s!.notes.some((n) => n.includes("Custo não informado"))).toBe(true);
  });

  it("lê o cupom, juntando a forma de pagamento quebrada em duas linhas", () => {
    expect(detectSalesLayout([CUPOM])).toBe("mp_cupom");
    const [s] = parseSalesReceipts([CUPOM], "mp_cupom");
    expect(s).toMatchObject({
      sourceId: "7654321",
      soldOn: "2026-11-03",
      client: "ANA SOUZA",
      seller: "JOSE",
      netCents: 296000,
      reasons: [],
    });
    expect(s!.items.map((i) => [i.kind, i.unitCents, i.imei])).toEqual([
      ["aparelho", 290000, "359876543210987"],
      ["produto", 6000, null],
    ]);
    expect(s!.payments.map((p) => [p.method, p.amountCents, p.installments])).toEqual([
      ["CARTAO DE CREDITO", 290000, 3],
      ["PIX", 6000, null],
    ]);
  });

  it("monta o envio ao banco com ID de origem, pagamento e IMEI como texto", () => {
    const [s] = parseSalesReceipts([A4], "mp_recibo");
    const p = salePayload(s!);
    expect(p).toMatchObject({
      source_sale_id: "1234567",
      sold_on: "2026-11-15",
      discount: "100.00",
      payment_method: "Cartão de crédito R$ 3.000,00 (10x); Pix R$ 500,00",
    });
    expect(p.items[0]).toMatchObject({
      imei: "351234567890123",
      unit_price: "3500.00",
      unit_cost: null,
      kind: "aparelho",
    });
  });

  it("relatório em tabela: três itens da mesma venda viram uma venda só, sem triplicar", () => {
    const report = page(1, [
      [10, [[10, "Relatório de vendas"]]],
      [
        20,
        [
          [10, "Venda"],
          [60, "Data"],
          [120, "Cliente"],
          [220, "Vendedor"],
          [300, "Produto"],
          [450, "Qtd"],
          [480, "Valor"],
          [540, "Desconto"],
          [600, "Custo"],
        ],
      ],
      [
        30,
        [
          [10, "1001"],
          [60, "05/11/2026"],
          [120, "CARLA"],
          [220, "PEDRO"],
          [300, "IPHONE 12 64GB PRETO"],
          [450, "1"],
          [480, "2.000,00"],
          [540, "0,00"],
          [600, "1.500,00"],
        ],
      ],
      [
        40,
        [
          [10, "1001"],
          [60, "05/11/2026"],
          [120, "CARLA"],
          [220, "PEDRO"],
          [300, "CAPA"],
          [450, "1"],
          [480, "50,00"],
          [540, "10,00"],
          [600, "15,00"],
        ],
      ],
      [
        50,
        [
          [10, "1001"],
          [60, "05/11/2026"],
          [120, "CARLA"],
          [220, "PEDRO"],
          [300, "PELICULA"],
          [450, "2"],
          [480, "60,00"],
          [540, "0,00"],
          [600, "10,00"],
        ],
      ],
      [
        60,
        [
          [10, "1002"],
          [60, "06/11/2026"],
          [120, "BRUNO"],
          [220, "PEDRO"],
          [300, "CABO"],
          [450, "1"],
          [480, "40,00"],
          [540, ""],
          [600, ""],
        ],
      ],
      [
        70,
        [
          [10, "Total"],
          [480, "2.150,00"],
        ],
      ],
    ]);
    const t = buildTable(
      [report],
      SALES_FIELDS.flatMap((f) => f.words),
    );
    expect(t.headers).toEqual([
      "Venda",
      "Data",
      "Cliente",
      "Vendedor",
      "Produto",
      "Qtd",
      "Valor",
      "Desconto",
      "Custo",
    ]);
    const map = guessMapping(t.headers, SALES_FIELDS);
    expect(map).toMatchObject({
      sale_id: 0,
      date: 1,
      client: 2,
      seller: 3,
      description: 4,
      quantity: 5,
      gross: 6,
      discount: 7,
      cost: 8,
    });
    const sales = salesFromTable(t, map);
    expect(sales).toHaveLength(2);
    const a = sales.find((s) => s.sourceId === "1001")!;
    expect(a.items).toHaveLength(3);
    expect(a).toMatchObject({
      soldOn: "2026-11-05",
      grossCents: 211000,
      discountCents: 1000,
      netCents: 210000,
      costKnown: true,
    });
    expect(a.items[2]).toMatchObject({ quantity: 2, unitCents: 3000, unitCostCents: 500 });
    expect(sales.find((s) => s.sourceId === "1002")).toMatchObject({
      netCents: 4000,
      costKnown: false,
    });
  });
});

describe("PDF de estoque", () => {
  const stock = page(1, [
    [
      20,
      [
        [10, "Tipo"],
        [70, "Produto"],
        [250, "IMEI"],
        [340, "SKU"],
        [400, "Variação"],
        [460, "Qtd"],
        [500, "Custo"],
        [560, "Preço"],
      ],
    ],
    [
      30,
      [
        [10, "Celular"],
        [70, "IPHONE 14 128GB MEIA NOITE SEMINOVO"],
        [250, "350000000000001"],
        [460, "1"],
        [500, "2.000,00"],
        [560, "2.600,00"],
      ],
    ],
    [
      40,
      [
        [10, "Acessório"],
        [70, "CAPA SILICONE"],
        [340, "CAP-01"],
        [400, "PRETA"],
        [460, "12"],
        [500, "8,00"],
        [560, "39,90"],
      ],
    ],
    [
      50,
      [
        [10, "Celular"],
        [70, "IPHONE 13 128GB"],
        [460, "3"],
        [500, "1.700,00"],
      ],
    ],
    [
      60,
      [
        [10, ""],
        [70, "APPLE PENCIL"],
        [460, "2"],
      ],
    ],
  ]);
  it("separa aparelhos e acessórios e pede revisão quando falta identificação ou a classificação é incerta", () => {
    const t = buildTable(
      [stock],
      STOCK_FIELDS.flatMap((f) => f.words),
    );
    const rows = stockFromTable(t, guessMapping(t.headers, STOCK_FIELDS));
    expect(rows.map((r) => r.kind)).toEqual(["aparelho", "acessorio", "aparelho", "acessorio"]);
    expect(rows[0]).toMatchObject({
      imei: "350000000000001",
      storage: "128 GB",
      condition: "seminovo",
      costCents: 200000,
      priceCents: 260000,
      reasons: [],
    });
    expect(rows[1]).toMatchObject({
      sku: "CAP-01",
      variation: "PRETA",
      quantity: 12,
      costCents: 800,
      priceCents: 3990,
      reasons: [],
    });
    expect(rows[2]!.reasons[0]).toContain("3 aparelhos sem IMEI");
    expect(rows[3]).toMatchObject({ ambiguous: true });
    expect(stockPayload(rows[0]!)).toMatchObject({
      kind: "aparelho",
      imei: "350000000000001",
      cost: "2000.00",
      price: "2600.00",
    });
    expect(
      stockPayload(rows[1]!, { mode: "somar", localId: "x", expectedQuantity: 5 }),
    ).toMatchObject({ mode: "somar", quantity: 12, expected_quantity: 5 });
  });

  it("mostra o saldo depois: somar ou usar como saldo final", () => {
    expect(balanceAfter(5, 12, "somar")).toBe(17);
    expect(balanceAfter(5, 12, "saldo_final")).toBe(12);
  });

  it("lê a descrição do Mercado Phone guardando IMEI e série como texto", () => {
    const p = parseMpProduct(
      "Celular - IPHONE 14 - IMEI: 012345678901234 - SEMINOVO - 128GB - MEIA NOITE - KD7XPC2150 - Id: 1 - Saúde bateria: 78 - APPLE",
    );
    expect(p).toMatchObject({
      kind: "aparelho",
      model: "IPHONE 14",
      imei: "012345678901234",
      serial: "KD7XPC2150",
      storage: "128 GB",
      color: "Meia Noite",
      battery: 78,
      condition: "seminovo",
    });
    expect(parseMpProduct("Acessorios - CASE APPLE FECHADA - Id: 8362271").kind).toBe("produto");
  });
});
