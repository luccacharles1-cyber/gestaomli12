// Termos do Mercado Phone da DeLucca (cadastros 4511, 4536, 10686, 15480, 15482 e 22489).
// O texto é contratual: não reescreva. receipt-terms.test.ts confere cada parágrafo com o original.

export type WarrantyTermId =
  "lacrado" | "lacrado_entrada" | "seminovo" | "seminovo_entrada" | "seminovo_90";
export type Term = {
  label: string;
  font: "helvetica" | "times";
  size: number;
  align: "left" | "center";
  paragraphs: string[];
};

/** Os termos são contratos da DeLucca. Nenhuma outra loja do sistema pode emiti-los. */
export const TERMS_STORE_DOCUMENT = "58942726000123";
export function storeHasReceiptTerms(document: string | null | undefined): boolean {
  return (document ?? "").replace(/\D/g, "") === TERMS_STORE_DOCUMENT;
}
/** Cabeçalho da loja como sai no recibo do Mercado Phone. */
export const RECEIPT_STORE = {
  name: "DeLucca",
  address: "Rua Montes Claros 1021 Santa Luzia MG 33.120-430",
  document: "58.942.726/0001-23",
  phone: "(31) 99208-4578",
};

const APPLE_URL = "https://support.apple.com/pt-br/guide/iphone/welcome/ios.";
const H_OBJETO = "DO OBJETO";
const H_COMPRADOR = "DAS OBRIGAÇÕES DO COMPRADOR";
const H_VENDEDORA = "DAS OBRIGAÇÕES DA VENDEDORA";
const H_GARANTIA = "DA GARANTIA DO PRODUTO";
const H_ENTRADA = "DO APARELHO CELULAR UTILIZADO COMO PARTE DO PAGAMENTO";
const H_GERAIS = "DISPOSIÇÕES GERAIS";
const CIENTE = ["______________________", "Ciente"];

const MANUAL =
  "Não sejam seguidas as recomendações de conservação e uso contidas no manual de instrução do próprio fabricante;";
const MAU_USO =
  "Seja constatado defeito no produto decorrente de negligência, imperícia ou mau uso pelo próprio consumidor;";
const TERCEIROS =
  "O produto seja examinado, adulterado ou consertado por terceiros sem autorização da Delucca;";
const SERIE =
  "Houver remoção e/ou alteração do número de série do equipamento ou de quaisquer dos seus componentes internos;";
const LACRE = "O produto tiver o lacre/selo violado, quando houver;";
const PECA =
  "Caso ocorra a utilização de hardware, peça ou componente não original ou homologadas;";
const EXCLUSOES_FIM = [
  "Caso ocorra alteração/modificação do software ou sistema operacional original do produto;",
  "Caso seja constatado danos físicos ou químicos internos ou externos ao produto decorrente de choque, queda, ato e efeito causado por ação de agentes da natureza, líquidos, oxidação, oscilações de tensão elétrica, exposição excessiva ao calor ou pressão excessiva na tela;",
  "Quando for constatado que o defeito foi causado por equipamento a ele conectado.",
  "Desgaste natural em razão do envelhecimento do produto;",
];
const ESTETICOS = "Danos estéticos, incluindo arranhões, amassados e rachaduras no produto";
const EXCLUSOES = [MANUAL, MAU_USO, TERCEIROS, SERIE, LACRE, PECA, ...EXCLUSOES_FIM];

// Corpos de cláusula compartilhados; "n" já vem com o ordinal usado em cada termo ("1a" ou "1ª").
const c = (n: string, text: string) => `Cláusula ${n}: ${text}`;
const SEM_REPARO_LOJA =
  "Caso a Delucca receba o aparelho celular para exercício da garantia e constate uma das ilegalidades supracitadas, o comprador será comunicado imediatamente sobre a não cobertura do reparo de forma gratuita.";
const SEM_REPARO_FABRICANTE =
  "Caso a Delucca ou a fabricante receba o aparelho celular para exercício da garantia e constate uma das ilegalidades supracitadas, o comprador será comunicado imediatamente sobre a não cobertura do reparo de forma gratuita.";
const RETIRADA =
  "Após a constatação e comunicação do comprador, o aparelho ficará disponível para retirada em loja mediante agendamento.";
const NAO_ABERTO =
  "A Delucca não garante que o item adquirido nunca foi aberto para reparo ou substituição de peça, estando o comprador ciente de tal condição.";
const PROTECAO =
  "utilizar o aparelho celular com proteção adequada, itens originais do fabricante ou homologados, bem como a instalar apenas aplicativos fornecidos no sistema da fabricante (Apple Store).";
const PROCURAR_LOJA =
  "Na hipótese de o produto apresentar falha ou vício de fabricação dentro do prazo de garantia, o consumidor deverá procurar imediatamente a Delucca, não sendo permitido que terceiros avaliem ou reparem o produto, sob pena do comprador ser responsável por tal ato, eximindo a Delucca do dever de reparar, além da perda da garantia.";
const PRAZO_REPARO =
  "terá o prazo de 30 dias para reparar o produto em questão, contados a partir do momento em que o produto for recebido pela mesma.";
const TROCA =
  "Caso não seja possível efetuar o reparo dentro do prazo de 30 dias e o cliente opte pela troca do produto, deverá ser analisada a disponibilidade do estoque de seminovos, não podendo o consumidor exigir outro aparelho com a mesma cor e saúde da bateria equivalente, tendo em vista tratar-se de um produto seminovo, garantindo a Delucca que será entregue um produto em plenas condições de uso, mesmo modelo e capacidade de armazenamento.";
const BACKUP =
  "Caso seja necessário o reparo e formatação do aparelho celular, é responsabilidade do comprador manter atualizado o backup se assim entender, não sendo a Delucca responsável pela perda dos dados, contatos, imagens, vídeos etc.";
const AUXILIO =
  "A Delucca prestará total auxílio ao comprador, informando todo o procedimento necessário para exercer sua garantia junto ao fabricante.";
const IMAGEM =
  "Ao assinar o presente contrato, o comprador concorda que a Delucca poderá utilizar suas imagens sejam elas mediante vídeo ou fotografia, nas redes sociais da loja, para fins comerciais e de marketing.";
const CESSAO =
  "A cessão dos direitos de uso e reprodução da imagem do comprador, não gera nenhum ônus lucrativo ao cedente, ocorrendo de forma gratuita e voluntária.";
const EMPRESA =
  "O comprador concorda que a única empresa participante da negociação deste produto é a Delucca";
const EXERCIDA =
  "A garantia elencada no presente contrato deverá ser exercida exclusivamente pelo comprador qualificado neste ato";
const CESSARA = "A garantia do produto cessará nos seguintes casos:";
const RESISTENCIA =
  "A Delucca orienta o comprador a não expor o celular a líquidos ou poeira, tendo em vista que a própria fabricante do aparelho aduz que a resistência contra respingos, líquidos e poeira não é uma condição permanente e pode diminuir com o tempo, gerando assim maior durabilidade do celular.";

// Os campos em branco são preenchidos à mão, como no recibo original.
const entrada = (n: number) => [
  H_ENTRADA,
  c(
    `${n}ª`,
    "O comprador entrega na data da assinatura deste documento seu aparelho celular modelo: __________________________, IMEI: _______________________, saúde da bateria: _____, marcas de uso: ____________________________________________________, sendo abatido o montante de R$ _____________________, do valor final.",
  ),
  c(
    `${n + 1}ª`,
    "O Comprador declara que é proprietário e adquiriu o aparelho celular que está sendo entregue como parte de pagamento por meios legais, inexistindo qualquer espécie de irregularidade ou ilicitude.",
  ),
  c(
    `${n + 2}ª`,
    "Após a assinatura deste contrato, o comprador confirma que o aparelho cedido nunca foi aberto e se encontra com todas as peças originais, inexistindo substituições, reparo do hardware ou software.",
  ),
  c(
    `${n + 3}ª`,
    "Caso a Delucca constate posteriormente irregularidades no aparelho cedido como parte do pagamento, poderá pleitear de forma extrajudicial ou judicial o devido ressarcimento de possíveis prejuízos.",
  ),
  c(
    `${n + 4}ª`,
    "O Comprador concorda em fornecer informações do aparelho celular entregue como parte do pagamento posteriormente, se assim fizer necessário.",
  ),
];

const seminovo = (days: 90 | 180) => [
  "GARANTIA SEMINOVO",
  c(
    "1a",
    "O comprador está adquirindo o produto descrito acima, em plenas condições de uso, devidamente testado, concordando com todas as características e estado do item, inexistindo qualquer defeito, mediante valor e forma de pagamento ajustado entre as partes.",
  ),
  c(
    "2a",
    `Por tratar-se de um aparelho seminovo, todas as informações e características do produto foram repassadas pelo vendedor no ato da compra, mas também poderão ser extraídas diretamente no site do fabricante, sendo esse: ${APPLE_URL}`,
  ),
  c("3a", NAO_ABERTO),
  H_COMPRADOR,
  c(
    "4a",
    "Trata-se de um aparelho seminovo, desta forma, a Delucca orienta o comprador a não expor o celular a líquidos ou poeira, tendo em vista que a própria fabricante do aparelho aduz que a resistência contra respingos, água e poeira não é uma condição permanente e pode diminuir com o tempo, gerando assim maior durabilidade do celular.",
  ),
  c("5a", `O consumidor se compromete a ${PROTECAO}`),
  H_VENDEDORA,
  c("6a", PROCURAR_LOJA),
  c("7a", `A Delucca ${PRAZO_REPARO}`),
  c("8a", TROCA),
  c("9a", BACKUP),
  H_GARANTIA,
  c(
    "10a",
    `A garantia será de ${days} dias, contados do recebimento ou retirada em loja do produto, respeitando o Código de Defesa do Consumidor e será prestada pela própria Delucca ou terceiros indicados pela mesma.`,
  ),
  c("11a", CESSARA),
  ...EXCLUSOES,
  `${ESTETICOS}.`,
  c("12a", SEM_REPARO_LOJA),
  c("13a", RETIRADA),
  H_GERAIS,
  c("15a", IMAGEM),
  c("16a", CESSAO),
  c("17a", `${EMPRESA}.`),
  c("18a", `${EXERCIDA}, o qual deverá apresentar o presente termo ao acionar a garantia.`),
  ...CIENTE,
];

export const WARRANTY_TERMS: Record<WarrantyTermId, Term> = {
  lacrado: {
    label: "Lacrado: 12 meses pela Apple",
    font: "helvetica",
    size: 8,
    align: "left",
    paragraphs: [
      "Termo de Garantia Lacrado",
      H_OBJETO,
      c(
        "1a",
        "O comprador está adquirindo o produto descrito acima, em plenas condições de uso, devidamente lacrado, testado, concordando com todas as características, inexistindo qualquer defeito, mediante valor e forma de pagamento ajustado entre as partes.",
      ),
      c(
        "2a",
        `Por tratar-se de um aparelho lacrado, o item acompanha manual impresso pelo fabricante, mas também poderá ser extraído diretamente no site do fabricante, sendo esse: ${APPLE_URL}`,
      ),
      H_COMPRADOR,
      c("3a", RESISTENCIA),
      c("4a", `O consumidor se compromete a ${PROTECAO}`),
      H_VENDEDORA,
      c(
        "5a",
        "Na hipótese de o produto apresentar falha ou vício de fabricação dentro do prazo de garantia, o consumidor deverá procurar imediatamente a fabricante Apple, não sendo permitido que terceiros avaliem ou reparem o produto, sob pena do comprador ser responsável por tal ato, eximindo a Delucca do dever de reparar, além da perda da garantia junto ao fabricante",
      ),
      c("6a", AUXILIO),
      c("7a", BACKUP),
      H_GARANTIA,
      c(
        "8a",
        "A garantia do produto terá validade por 12 meses, contados do recebimento ou retirada em loja, garantia essa fornecida pelo próprio fabricante e que deverá ser acionada seguindo os procedimentos internos da Apple.",
      ),
      c("9a", CESSARA),
      ...EXCLUSOES,
      `${ESTETICOS};`,
      c("10a", SEM_REPARO_FABRICANTE),
      c("11a", RETIRADA),
      H_GERAIS,
      c("13a", IMAGEM),
      c("14a", CESSAO),
      c("15a", `${EMPRESA}, registrada no CNPJ informado anteriormente.`),
      c("16a", `${EXERCIDA} junto ao fabricante.`),
      ...CIENTE,
    ],
  },
  lacrado_entrada: {
    label: "Lacrado + aparelho de entrada: 12 meses pela Apple",
    font: "times",
    size: 9,
    align: "left",
    paragraphs: [
      H_OBJETO,
      c(
        "1ª",
        "O comprador está adquirindo o produto descrito acima, em plenas condições de uso, devidamente lacrado, testado, concordando com todas as características, inexistindo qualquer defeito, mediante valor e forma de pagamento ajustado entre as partes.",
      ),
      c(
        "2ª",
        `Por tratar-se de um aparelho lacrado, o item acompanha manual impresso pelo fabricante, mas também poderá ser extraído diretamente no site da fabricante, através do site: ${APPLE_URL}`,
      ),
      H_COMPRADOR,
      c("3ª", RESISTENCIA.replace(/^A/, "a")),
      c("4ª", `O consumidor se compromete a ${PROTECAO}`),
      H_VENDEDORA,
      c(
        "5ª",
        "Na hipótese de o produto apresentar falha ou vício de fabricação dentro do prazo de garantia, o consumidor deverá procurar imediatamente a fabricante Apple, não sendo permitido que terceiros avaliem ou reparem o produto, sob pena de o comprador ser responsável por tal ato, eximindo a Delucca do dever de reparar, além da perda da garantia junto ao fabricante.",
      ),
      c("6ª", AUXILIO),
      c("7ª", BACKUP.replace("é responsabilidade", "é de responsabilidade")),
      H_GARANTIA,
      c(
        "8ª",
        "A garantia do produto terá validade de 12 meses, contados do recebimento ou retirada em loja, garantia essa fornecida pelo próprio fabricante e que deverá ser acionada seguindo os procedimentos internos da Apple.",
      ),
      c("9ª", CESSARA),
      MANUAL,
      MAU_USO,
      TERCEIROS.replace("Delucca;", "Delucca ou Apple;"),
      SERIE,
      LACRE,
      PECA.replace("homologadas", "homologados"),
      ...EXCLUSOES_FIM,
      `${ESTETICOS};`,
      c("10ª", SEM_REPARO_FABRICANTE),
      c("11ª", RETIRADA),
      ...entrada(13),
      H_GERAIS,
      c("18ª", IMAGEM),
      c("19ª", CESSAO),
      // Única correção: no Mercado Phone esta cláusula cita outra empresa ("Storz Imports").
      c("20ª", `${EMPRESA}, registrada no CNPJ informado anteriormente.`),
      c("21ª", `${EXERCIDA} juntamente ao fabricante.`),
    ],
  },
  seminovo: {
    label: "Seminovo: 180 dias",
    font: "helvetica",
    size: 8,
    align: "left",
    paragraphs: seminovo(180),
  },
  seminovo_90: {
    label: "Seminovo: 90 dias",
    font: "helvetica",
    size: 8,
    align: "left",
    paragraphs: seminovo(90),
  },
  seminovo_entrada: {
    label: "Seminovo + aparelho de entrada: 180 dias",
    font: "times",
    size: 10,
    align: "center",
    paragraphs: [
      H_OBJETO,
      c(
        "1ª",
        "O comprador está adquirindo o produto seminovo descrito acima, em plenas condições de uso, devidamente testado, concordando com todas as características e estado do item, inexistindo qualquer defeito, mediante valor e forma de pagamento ajustado entre as partes.",
      ),
      c(
        "2ª",
        `Por tratar-se da compra de um aparelho seminovo, todas as informações e características do produto foram repassadas pelo vendedor no ato da venda, mas também poderão ser extraídas diretamente no site do fabricante, sendo esse: ${APPLE_URL}`,
      ),
      c("3ª", NAO_ABERTO),
      H_COMPRADOR,
      c(
        "4ª",
        "Trata-se da aquisição de um aparelho seminovo, desta forma, a Delucca orienta o comprador a não expor o celular a líquidos ou poeira, tendo em vista que a própria fabricante do aparelho aduz que a resistência a poeira, líquidos e respingos não é uma condição permanente e pode diminuir com o tempo.",
      ),
      c("5ª", `O comprador se compromete a ${PROTECAO}`),
      H_VENDEDORA,
      c("6ª", PROCURAR_LOJA),
      c("7ª", `A empresa Delucca ${PRAZO_REPARO}`),
      c("8ª", TROCA),
      c("9ª", BACKUP),
      H_GARANTIA,
      c(
        "10ª",
        "A garantia do produto será de 180 dias, contados do recebimento ou retirada em loja, respeitando o Código de Defesa do Consumidor e será prestada pela própria Delucca ou terceiros indicados pela mesma.",
      ),
      c("11ª", CESSARA),
      MANUAL.replace("fabricante;", "fabricante, seja ele físico ou virtual;"),
      ...EXCLUSOES.slice(1),
      `${ESTETICOS}.`,
      c("12ª", SEM_REPARO_LOJA),
      c("13ª", RETIRADA),
      ...entrada(15),
      H_GERAIS,
      c("20ª", IMAGEM),
      c("21ª", CESSAO),
      c("22ª", `${EMPRESA}, registrada no CNPJ informado anteriormente.`),
      c("23ª", `${EXERCIDA}, o qual deverá apresentar o presente termo ao acionar a garantia.`),
    ],
  },
};

/** Termo de Compra: o cliente é o vendedor do aparelho entregue na troca. O último parágrafo é a data de emissão. */
export const PURCHASE_TERM = [
  "Pelo presente instrumento, o(a) vendedor(a) acima identificado(a) declara, sob as penas da lei, ser o legítimo proprietário do aparelho celular descrito neste documento e possuir plena capacidade para realizar sua venda.",
  "O(a) vendedor(a) garante que o aparelho é 100% original de fábrica, não se tratando de réplica, cópia, produto falsificado ou adulterado, responsabilizando-se integralmente pela veracidade desta declaração.",
  "Declara ainda que o aparelho possui origem lícita, não sendo objeto de furto, roubo, receptação, apropriação indébita ou qualquer outra irregularidade, bem como que não possui qualquer restrição judicial ou administrativa que impeça sua comercialização.",
  "O(a) vendedor(a) afirma que todas as informações fornecidas neste documento são verdadeiras, assumindo total responsabilidade civil e criminal por eventuais informações falsas, omissões ou prejuízos causados ao comprador em razão da inveracidade das declarações prestadas.",
  "O comprador declara ter recebido o aparelho nas condições descritas neste termo, após conferência de seu estado de conservação, funcionamento e identificação por meio dos números de série e IMEI.",
  "As partes reconhecem que este documento constitui prova da negociação realizada, produzindo todos os efeitos legais cabíveis a partir da data de sua assinatura.",
  "[data_atual]",
];

/** Regra observada no Mercado Phone: só celular leva termo; condição + aparelho de entrada definem qual. */
export function pickTerm(
  phoneConditions: Array<string | null | undefined>,
  hasTradeIn: boolean,
): WarrantyTermId | null {
  if (!phoneConditions.length) return null;
  const isNew = phoneConditions.every((v) => /^(novo|lacrado)$/i.test((v ?? "").trim()));
  if (isNew) return hasTradeIn ? "lacrado_entrada" : "lacrado";
  return hasTradeIn ? "seminovo_entrada" : "seminovo";
}
