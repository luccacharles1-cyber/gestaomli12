// NFC-e (modelo 65): regras puras do módulo fiscal, sem banco nem rede, usadas no servidor e na tela.
// Nada aqui inventa classificação ou tributação: NCM, CFOP, CST/CSOSN, IBS/CBS e o limite de identificação do
// consumidor vêm da configuração da loja, validada pelo responsável fiscal. Faltou → pendência, nunca um padrão.
import { cpfValid, digits } from "./mdm-dashboard";
import { centsToDecimal, toCents } from "./money";

// --- Status -----------------------------------------------------------------------------------------------------
export type FiscalStatus =
  | "em_validacao"
  | "processando"
  | "aguardando_consulta"
  | "autorizada"
  | "rejeitada"
  | "denegada"
  | "cancelada";
export type CancelStatus = "processando" | "rejeitado" | "concluido";
export type DeliveryStatus = "pendente" | "processando" | "aceito" | "entregue" | "falhou";
export type DeliveryChannel = "whatsapp" | "email";
export type FiscalEnvironment = "homologacao" | "producao";

export const FISCAL_STATUS_LABEL: Record<FiscalStatus | "nao_emitida", string> = {
  nao_emitida: "Não emitida",
  em_validacao: "Em validação",
  processando: "Em processamento",
  aguardando_consulta: "Falha de comunicação — aguardando consulta",
  autorizada: "Autorizada",
  rejeitada: "Rejeitada",
  denegada: "Denegada",
  cancelada: "Cancelada",
};
export const CANCEL_STATUS_LABEL: Record<CancelStatus, string> = {
  processando: "Cancelamento em processamento",
  rejeitado: "Cancelamento rejeitado",
  concluido: "Cancelada",
};
export const DELIVERY_STATUS_LABEL: Record<DeliveryStatus, string> = {
  pendente: "Pendente",
  processando: "Em processamento",
  aceito: "Aceito pelo serviço",
  entregue: "Entregue",
  falhou: "Falhou",
};
export const ENVIRONMENT_LABEL: Record<FiscalEnvironment, string> = {
  homologacao: "Homologação (sem valor fiscal)",
  producao: "Produção",
};

/** Notas que ocupam a venda: enquanto houver uma, outra emissão devolve a mesma (clique duplo, concorrência). */
export const ACTIVE_FISCAL_STATUSES: FiscalStatus[] = [
  "em_validacao",
  "processando",
  "aguardando_consulta",
  "autorizada",
];

// Ordem para eventos repetidos ou fora de ordem: o status nunca volta. Igual ao public.fiscal_status_rank (0067).
export const FISCAL_RANK: Record<FiscalStatus, number> = {
  em_validacao: 0,
  processando: 1,
  aguardando_consulta: 1,
  rejeitada: 2,
  autorizada: 4,
  denegada: 5,
  cancelada: 5,
};
export function fiscalCanMove(from: FiscalStatus, to: FiscalStatus): boolean {
  if (from === to) return true;
  if (FISCAL_RANK[from] === 5) return false; // denegada e cancelada são finais
  return FISCAL_RANK[to] >= FISCAL_RANK[from];
}

// Entrega por canal: "entregue" só com confirmação; uma falha não desfaz uma entrega confirmada.
export const DELIVERY_RANK: Record<DeliveryStatus, number> = {
  pendente: 0,
  processando: 1,
  aceito: 2,
  falhou: 2.5,
  entregue: 3,
};
export function deliveryCanMove(from: DeliveryStatus, to: DeliveryStatus): boolean {
  return from === to || DELIVERY_RANK[to] > DELIVERY_RANK[from];
}
/** Status de messages (WhatsApp) → status de entrega da nota. Igual ao gatilho fiscal_delivery_from_message (0067). */
export function deliveryFromMessage(status: string): DeliveryStatus {
  if (status === "delivered" || status === "read") return "entregue";
  if (status === "sent" || status === "accepted") return "aceito";
  if (status === "failed") return "falhou";
  return "processando"; // pending, unknown (sem resposta da Meta: não reenviar sozinho)
}

/** Espera progressiva entre consultas ao provedor: 5 s, 10 s, 20 s… até 5 min. */
export function nextCheckDelaySeconds(attempts: number): number {
  return Math.min(300, 5 * 2 ** Math.max(0, Math.min(attempts, 10)));
}

// --- Validações de formato ---------------------------------------------------------------------------------------
export function cnpjValid(v: string): boolean {
  const d = digits(v);
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const calc = (n: number) => {
    const w =
      n === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const s = w.reduce((acc, wi, i) => acc + Number(d[i]) * wi, 0);
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}
export const UFS = [
  "AC",
  "AL",
  "AM",
  "AP",
  "BA",
  "CE",
  "DF",
  "ES",
  "GO",
  "MA",
  "MG",
  "MS",
  "MT",
  "PA",
  "PB",
  "PE",
  "PI",
  "PR",
  "RJ",
  "RN",
  "RO",
  "RR",
  "RS",
  "SC",
  "SE",
  "SP",
  "TO",
] as const;
export const CRT_LABEL: Record<number, string> = {
  1: "Simples Nacional",
  2: "Simples Nacional — excesso de sublimite",
  3: "Regime normal",
  4: "Simples Nacional — MEI",
};
export const CSOSN_OPTIONS = ["101", "102", "103", "201", "202", "203", "300", "400", "500", "900"];
export const CST_OPTIONS = ["00", "10", "20", "30", "40", "41", "50", "51", "60", "61", "70", "90"];
const CSOSN = CSOSN_OPTIONS;
const CST_ICMS = CST_OPTIONS;
const CST_WITH_RATE = ["00", "10", "20", "51", "70", "90"];
export const emailValid = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());

/** CPF parcialmente mascarado (LGPD): ***.456.789-**; CNPJ mostra só a raiz. */
export function maskDocument(doc: string | null | undefined): string | null {
  const d = digits(doc);
  if (d.length === 11) return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`;
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/****-**`;
  return null;
}
export function maskRecipient(channel: DeliveryChannel, v: string): string {
  if (channel === "email") {
    const [u = "", dom = ""] = v.trim().split("@");
    return `${u.slice(0, 2)}***@${dom}`;
  }
  const d = digits(v);
  return d.length >= 4 ? `(**) *****-${d.slice(-4)}` : "***";
}

// --- Configuração ------------------------------------------------------------------------------------------------
export type FiscalSettings = {
  legal_name: string | null;
  trade_name: string | null;
  cnpj: string | null;
  ie: string | null;
  crt: number | null;
  street: string | null;
  street_number: string | null;
  complement: string | null;
  district: string | null;
  city: string | null;
  city_ibge: string | null;
  uf: string | null;
  cep: string | null;
  phone: string | null;
  provider: string | null;
  environment: FiscalEnvironment;
  serie: number;
  consumer_id_threshold: string | number | null;
  cancel_window_minutes: number;
  pix_tpag: "17" | "20" | null;
};
export type CredentialStatus = {
  has_token: boolean;
  has_certificate: boolean;
  certificate_valid_until: string | null;
  has_csc: boolean;
};
export type ProviderNeeds = { token: boolean; certificate: boolean; csc: boolean };
/** Linha de fiscal_settings como a tela recebe (preferências de envio incluídas). */
export type StoredFiscalSettings = FiscalSettings & {
  auto_send_whatsapp: boolean;
  auto_send_email: boolean;
  whatsapp_template_name: string | null;
  whatsapp_template_lang: string;
  homolog_recipients: string[];
  updated_at: string | null;
};
/** Situação das credenciais (nunca o segredo): cadastrado ou não, 4 últimos do token, validade do certificado, id do CSC. */
export type StoredCredentialStatus = CredentialStatus & {
  environment: FiscalEnvironment;
  token_last4: string | null;
  csc_id: string | null;
  has_webhook_secret: boolean;
  updated_at: string | null;
};

export type ItemKind = "aparelho_novo" | "aparelho_seminovo" | "acessorio";
export const ITEM_KIND_LABEL: Record<ItemKind, string> = {
  aparelho_novo: "Aparelhos novos",
  aparelho_seminovo: "Aparelhos seminovos",
  acessorio: "Acessórios e produtos",
};
export type FiscalRule = {
  ncm: string | null;
  cest: string | null;
  origem: number | null;
  cfop: string | null;
  cst_icms: string | null;
  icms_aliquota: string | number | null;
  pis_cst: string | null;
  cofins_cst: string | null;
  ibscbs_cst: string | null;
  ibscbs_class: string | null;
  unidade: string | null;
  gtin: string | null;
  validated_at: string | null;
};

// --- Pendências --------------------------------------------------------------------------------------------------
export type PendencyArea = "emitente" | "provedor" | "produto" | "cliente" | "venda" | "operacao";
export type Pendency = { code: string; area: PendencyArea; message: string; blocking: boolean };

export function emitterPendencies(s: FiscalSettings | null): Pendency[] {
  const p: Pendency[] = [];
  const add = (code: string, message: string) =>
    p.push({ code, area: "emitente", message, blocking: true });
  if (!s)
    return [
      {
        code: "sem_config",
        area: "emitente",
        message: "Configure os dados fiscais da loja em Configurações > Fiscal.",
        blocking: true,
      },
    ];
  if (!s.legal_name?.trim()) add("razao_social", "Informe a razão social.");
  if (!cnpjValid(s.cnpj ?? "")) add("cnpj", "CNPJ do emitente ausente ou inválido.");
  if (!s.ie?.trim()) add("ie", "Informe a inscrição estadual do emitente.");
  if (!s.crt || !CRT_LABEL[s.crt]) add("crt", "Informe o regime tributário (CRT).");
  if (!s.street?.trim() || !s.street_number?.trim() || !s.district?.trim() || !s.city?.trim())
    add("endereco", "Complete o endereço do emitente (rua, número, bairro e município).");
  if (!/^\d{7}$/.test(s.city_ibge ?? ""))
    add("ibge", "Informe o código IBGE do município (7 dígitos).");
  if (!s.uf || !(UFS as readonly string[]).includes(s.uf)) add("uf", "Informe a UF do emitente.");
  if (!/^\d{8}$/.test(digits(s.cep))) add("cep", "Informe o CEP do emitente (8 dígitos).");
  if (s.consumer_id_threshold == null || s.consumer_id_threshold === "")
    add(
      "limite_identificacao",
      "Informe o valor a partir do qual a sua UF exige identificar o consumidor (confira com o contador/Sefaz).",
    );
  return p;
}

export function providerPendencies(
  s: FiscalSettings | null,
  known: { label: string; needs: ProviderNeeds } | null,
  cred: CredentialStatus | null,
  today: string,
): Pendency[] {
  const p: Pendency[] = [];
  const add = (code: string, message: string) =>
    p.push({ code, area: "provedor", message, blocking: true });
  if (!s?.provider) {
    add(
      "provedor",
      "Escolha do provedor fiscal pendente: nenhum provedor foi contratado/configurado.",
    );
    return p;
  }
  if (!known) {
    add(
      "provedor_sem_integracao",
      `O provedor "${s.provider}" ainda não tem integração neste sistema.`,
    );
    return p;
  }
  const env = s.environment === "producao" ? "produção" : "homologação";
  if (known.needs.token && !cred?.has_token)
    add("token", `Cadastre a credencial do ${known.label} para ${env}.`);
  if (known.needs.certificate) {
    if (!cred?.has_certificate)
      add("certificado", `Cadastre o certificado digital (A1) para ${env}.`);
    else if (cred.certificate_valid_until && cred.certificate_valid_until < today)
      add("certificado_vencido", "O certificado digital está vencido.");
  }
  if (known.needs.csc && !cred?.has_csc)
    add("csc", `Cadastre o CSC e o identificador do CSC de ${env}.`);
  return p;
}

export function rulePendencies(
  kindLabel: string,
  r: FiscalRule | null,
  crt: number | null,
  env: FiscalEnvironment,
): Pendency[] {
  const p: Pendency[] = [];
  const add = (code: string, message: string, blocking = true) =>
    p.push({
      code: `${code}:${kindLabel}`,
      area: "produto",
      message: `${kindLabel}: ${message}`,
      blocking,
    });
  if (!r)
    return [
      {
        code: `sem_regra:${kindLabel}`,
        area: "produto",
        message: `${kindLabel}: dados fiscais não configurados (NCM, CFOP, CST/CSOSN…).`,
        blocking: true,
      },
    ];
  if (!/^\d{8}$/.test(r.ncm ?? "")) add("ncm", "NCM ausente ou inválido (8 dígitos).");
  if (r.cest && !/^\d{7}$/.test(r.cest)) add("cest", "CEST inválido (7 dígitos).");
  if (r.origem == null || r.origem < 0 || r.origem > 8)
    add("origem", "Informe a origem da mercadoria (0 a 8).");
  if (!/^5\d{3}$/.test(r.cfop ?? ""))
    add(
      "cfop",
      "CFOP ausente ou fora das operações internas (5xxx), as únicas admitidas na NFC-e.",
    );
  const simples = crt === 1 || crt === 2 || crt === 4;
  if (simples && !CSOSN.includes(r.cst_icms ?? ""))
    add("csosn", "Informe o CSOSN (regime do Simples Nacional).");
  if (crt === 3) {
    if (!CST_ICMS.includes(r.cst_icms ?? "")) add("cst", "Informe o CST do ICMS (regime normal).");
    else if (
      CST_WITH_RATE.includes(r.cst_icms ?? "") &&
      (r.icms_aliquota == null || r.icms_aliquota === "")
    )
      add("aliquota", `O CST ${r.cst_icms} exige a alíquota do ICMS.`);
  }
  if (!/^\d{2}$/.test(r.pis_cst ?? "")) add("pis", "Informe o CST do PIS.");
  if (!/^\d{2}$/.test(r.cofins_cst ?? "")) add("cofins", "Informe o CST da COFINS.");
  const ibsOk = /^\d{3}$/.test(r.ibscbs_cst ?? "") && /^\d{6}$/.test(r.ibscbs_class ?? "");
  // Reforma tributária (NT 2025.002): destaque de IBS/CBS obrigatório no regime normal; Simples a partir de 2027.
  if (!ibsOk)
    add("ibscbs", "Informe o CST e a classificação tributária (cClassTrib) de IBS/CBS.", crt === 3);
  if (!r.validated_at)
    add("validacao", "Regra ainda não validada pelo responsável fiscal.", env === "producao");
  return p;
}

// --- Montagem da nota ---------------------------------------------------------------------------------------------
export const PAYMENT_TPAG: Record<string, string | null> = {
  dinheiro: "01",
  cartao_credito: "03",
  cartao_debito: "04",
  crediario: "05",
  pix: null, // 17 (dinâmico) ou 20 (estático): definido em Configurações > Fiscal
  outro: "99",
};
export const TPAG_LABEL: Record<string, string> = {
  "01": "Dinheiro",
  "03": "Cartão de crédito",
  "04": "Cartão de débito",
  "05": "Crédito loja (crediário)",
  "17": "PIX dinâmico",
  "20": "PIX estático",
  "99": "Outros",
};
/** Teto nacional (Ajuste SINIEF 19/2016, cláusula 3ª, § 4º): a partir daqui é obrigatória a NF-e. */
export const NFCE_MAX_CENTS = 200_000_00;

export type SaleInput = {
  sale: {
    id: string;
    status: string;
    receipt_number: number | null;
    items_total: string | number;
    discount: string | number;
    trade_in_value: string | number;
    total: string | number;
    created_at: string;
  };
  devices: Array<{
    id: string;
    device_id: string;
    price: string | number;
    model: string;
    storage: string | null;
    color: string | null;
    condition: string;
    imei1: string | null;
    imei2: string | null;
    serial_number: string | null;
  }>;
  products: Array<{
    id: string;
    accessory_id: string | null;
    name: string;
    sku: string | null;
    quantity: number;
    unit_price: string | number;
    subtotal: string | number;
  }>;
  payments: Array<{ method: string; amount: string | number; installments: number | null }>;
  client: {
    id: string;
    name: string | null;
    document: string | null;
    whatsapp: string | null;
    email: string | null;
  } | null;
};
export type ReviewOptions = { identifyConsumer: boolean; consumerFinalConfirmed: boolean };

export type SnapshotItem = {
  n: number;
  kind: ItemKind;
  source_id: string;
  code: string;
  description: string;
  unit: string;
  quantity: number;
  unit_price: string;
  gross: string;
  discount: string;
  net: string;
  ncm: string | null;
  cest: string | null;
  origem: number | null;
  cfop: string | null;
  cst_icms: string | null;
  icms_aliquota: string | null;
  pis_cst: string | null;
  cofins_cst: string | null;
  ibscbs_cst: string | null;
  ibscbs_class: string | null;
  gtin: string;
  /** IMEI/série: só nas informações adicionais do item (infAdProd), nunca na descrição tributária. */
  additional_info: string | null;
};
export type NfceSnapshot = {
  version: 1;
  model: 65;
  environment: FiscalEnvironment;
  emitter: {
    cnpj: string;
    ie: string;
    legal_name: string;
    trade_name: string | null;
    crt: number;
    street: string;
    street_number: string;
    complement: string | null;
    district: string;
    city: string;
    city_ibge: string;
    uf: string;
    cep: string;
    phone: string | null;
  };
  consumer: { name: string | null; document: string; type: "cpf" | "cnpj" } | null;
  items: SnapshotItem[];
  totals: { items: string; discount: string; total: string };
  payments: Array<{
    tpag: string;
    label: string;
    amount: string;
    installments: number | null;
    card_integration: "nao_integrado" | null;
  }>;
  sale: { id: string; receipt_number: number | null; created_at: string };
};

/** Rateio do desconto proporcional ao valor de cada item, em centavos; a sobra vai para os maiores restos. */
export function splitDiscount(grossCents: number[], discountCents: number): number[] {
  const total = grossCents.reduce((a, b) => a + b, 0);
  if (discountCents <= 0 || total <= 0) return grossCents.map(() => 0);
  if (discountCents > total) throw new Error("Desconto maior que o valor dos itens.");
  const raw = grossCents.map((g) => (g * discountCents) / total);
  const out = raw.map(Math.floor);
  let rest = discountCents - out.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, f: r - Math.floor(r) }))
    .sort((a, b) => b.f - a.f || a.i - b.i);
  for (const { i } of order) {
    if (rest <= 0) break;
    if (out[i]! < grossCents[i]!) {
      out[i] = out[i]! + 1;
      rest--;
    }
  }
  return out;
}

type BuildArgs = {
  input: SaleInput;
  settings: FiscalSettings;
  rules: Partial<Record<ItemKind, FiscalRule>>;
  accessoryRules: Record<string, Partial<FiscalRule>>;
  options: ReviewOptions;
};

/** Monta a nota a partir da venda gravada (nunca de valores do navegador) e lista o que impede a emissão. */
export function buildNfce({ input, settings, rules, accessoryRules, options }: BuildArgs): {
  snapshot: NfceSnapshot;
  pendencies: Pendency[];
} {
  const pend: Pendency[] = [];
  const venda = (code: string, message: string, blocking = true) =>
    pend.push({ code, area: "venda", message, blocking });
  const s = input.sale;
  if (s.status !== "concluida") venda("status", "Só vendas concluídas podem ter NFC-e.");
  if (toCents(s.trade_in_value) > 0)
    pend.push({
      code: "troca",
      area: "operacao",
      blocking: true,
      message:
        "Venda com aparelho recebido na troca: o tratamento fiscal (documento de entrada do aparelho e forma de pagamento na NFC-e) precisa ser definido pelo contador antes da emissão.",
    });

  const env = settings.environment;
  const items: SnapshotItem[] = [];
  const kindsUsed = new Set<ItemKind>();
  for (const d of input.devices) {
    const kind: ItemKind = d.condition === "novo" ? "aparelho_novo" : "aparelho_seminovo";
    kindsUsed.add(kind);
    const ids = [
      d.imei1 && `IMEI ${d.imei1}`,
      d.imei2 && `IMEI 2 ${d.imei2}`,
      d.serial_number && `Série ${d.serial_number}`,
    ]
      .filter(Boolean)
      .join(" / ");
    const price = toCents(d.price);
    items.push(
      itemFrom(
        kind,
        d.device_id,
        d.device_id.slice(0, 8).toUpperCase(),
        [d.model, d.storage, d.color].filter(Boolean).join(" "),
        1,
        price,
        rules[kind] ?? null,
        null,
        ids || null,
      ),
    );
  }
  for (const p of input.products) {
    kindsUsed.add("acessorio");
    const over = (p.accessory_id && accessoryRules[p.accessory_id]) || null;
    const qty = Math.max(1, Math.round(p.quantity));
    const unit = toCents(p.unit_price);
    if (unit === 0)
      pend.push({
        code: `brinde:${p.id}`,
        area: "operacao",
        blocking: true,
        message: `"${p.name}" saiu como brinde (R$ 0,00): o contador precisa definir como o brinde entra na nota antes da emissão.`,
      });
    if (unit * qty !== toCents(p.subtotal))
      venda(`subtotal:${p.id}`, `O subtotal de "${p.name}" não fecha com quantidade × preço.`);
    items.push(
      itemFrom(
        "acessorio",
        p.accessory_id ?? p.id,
        p.sku?.trim() || (p.accessory_id ?? p.id).slice(0, 8).toUpperCase(),
        p.name,
        qty,
        unit,
        rules.acessorio ?? null,
        over,
        null,
      ),
    );
  }
  if (!items.length) venda("sem_itens", "A venda não tem itens.");

  const gross = items.map((i) => toCents(i.gross));
  const itemsCents = gross.reduce((a, b) => a + b, 0);
  const discountCents = toCents(s.discount);
  if (itemsCents !== toCents(s.items_total))
    venda("itens_total", "A soma dos itens não confere com o total de itens da venda.");
  let parts = gross.map(() => 0);
  try {
    parts = splitDiscount(gross, discountCents);
  } catch (e) {
    venda("desconto", (e as Error).message);
  }
  items.forEach((it, i) => {
    it.n = i + 1;
    it.discount = centsToDecimal(parts[i]!);
    it.net = centsToDecimal(gross[i]! - parts[i]!);
  });
  const totalCents = itemsCents - discountCents;
  if (toCents(s.trade_in_value) === 0 && totalCents !== toCents(s.total))
    venda("total", "O total calculado não confere com o total da venda.");
  if (totalCents >= NFCE_MAX_CENTS)
    pend.push({
      code: "teto",
      area: "operacao",
      blocking: true,
      message:
        "Operação de R$ 200.000,00 ou mais: a NFC-e é vedada e é obrigatória a NF-e (modelo 55).",
    });

  // Pagamentos: precisam fechar com o total da nota.
  const payments: NfceSnapshot["payments"] = [];
  for (const p of input.payments) {
    const amount = toCents(p.amount);
    if (amount <= 0) continue;
    let tpag = PAYMENT_TPAG[p.method] ?? null;
    if (p.method === "pix") tpag = settings.pix_tpag;
    if (!tpag) {
      pend.push({
        code: "pix",
        area: "emitente",
        blocking: true,
        message:
          "Defina em Configurações > Fiscal se o PIX é dinâmico (QR Code com valor) ou estático.",
      });
      continue;
    }
    payments.push({
      tpag,
      label: TPAG_LABEL[tpag] ?? tpag,
      amount: centsToDecimal(amount),
      installments: p.installments ?? null,
      card_integration: tpag === "03" || tpag === "04" || tpag === "17" ? "nao_integrado" : null,
    });
  }
  const paid = payments.reduce((a, p) => a + toCents(p.amount), 0);
  if (!pend.some((x) => x.code === "pix") && paid !== totalCents)
    venda("pagamentos", "As formas de pagamento não fecham com o total da nota.");

  // Regras fiscais por tipo de produto (e exceções por acessório).
  for (const k of kindsUsed)
    pend.push(...rulePendencies(ITEM_KIND_LABEL[k], rules[k] ?? null, settings.crt, env));
  for (const it of items) {
    if (it.kind === "acessorio" && accessoryRules[it.source_id]) {
      const merged = {
        ...(rules.acessorio ?? emptyRule()),
        ...stripNulls(accessoryRules[it.source_id]!),
      } as FiscalRule;
      pend.push(
        ...rulePendencies(`Produto "${it.description}"`, merged, settings.crt, env).filter((x) =>
          /^(ncm|cest|cfop|csosn|cst|aliquota|origem)/.test(x.code),
        ),
      );
    }
  }

  // Consumidor: identificação conforme o limite da UF configurado; nunca exigir CPF abaixo dele.
  const doc = digits(input.client?.document);
  const docType = doc.length === 11 ? "cpf" : doc.length === 14 ? "cnpj" : null;
  const docOk = docType === "cpf" ? cpfValid(doc) : docType === "cnpj" ? cnpjValid(doc) : false;
  const threshold =
    settings.consumer_id_threshold == null || settings.consumer_id_threshold === ""
      ? null
      : toCents(settings.consumer_id_threshold);
  const required = threshold != null && totalCents >= threshold;
  const identify = required || options.identifyConsumer;
  const cliente = (code: string, message: string) =>
    pend.push({ code, area: "cliente", message, blocking: true });
  if (identify) {
    if (!input.client)
      cliente(
        "cliente",
        required
          ? "Esta venda exige identificar o consumidor (limite da UF): vincule um cliente com CPF/CNPJ."
          : "Não há cliente na venda para identificar.",
      );
    else if (!docOk)
      cliente(
        "documento",
        required
          ? "Esta venda exige o CPF/CNPJ do consumidor (limite da UF): complete o cadastro do cliente."
          : "CPF/CNPJ do cliente ausente ou inválido: complete o cadastro ou emita sem identificar.",
      );
    if (docType === "cnpj" && !options.consumerFinalConfirmed)
      cliente(
        "consumidor_final",
        "Cliente com CNPJ: confirme que é consumidor final (não contribuinte do ICMS). Para revenda ou contribuinte, a operação exige NF-e.",
      );
  }

  const snapshot: NfceSnapshot = {
    version: 1,
    model: 65,
    environment: env,
    emitter: {
      cnpj: digits(settings.cnpj),
      ie: (settings.ie ?? "").trim(),
      legal_name: (settings.legal_name ?? "").trim(),
      trade_name: settings.trade_name?.trim() || null,
      crt: settings.crt ?? 0,
      street: (settings.street ?? "").trim(),
      street_number: (settings.street_number ?? "").trim(),
      complement: settings.complement?.trim() || null,
      district: (settings.district ?? "").trim(),
      city: (settings.city ?? "").trim(),
      city_ibge: settings.city_ibge ?? "",
      uf: settings.uf ?? "",
      cep: digits(settings.cep),
      phone: digits(settings.phone) || null,
    },
    consumer:
      identify && docOk && docType
        ? { name: input.client?.name?.trim() || null, document: doc, type: docType }
        : null,
    items,
    totals: {
      items: centsToDecimal(itemsCents),
      discount: centsToDecimal(discountCents),
      total: centsToDecimal(totalCents),
    },
    payments,
    sale: { id: s.id, receipt_number: s.receipt_number, created_at: s.created_at },
  };
  return { snapshot, pendencies: pend };
}

function emptyRule(): FiscalRule {
  return {
    ncm: null,
    cest: null,
    origem: null,
    cfop: null,
    cst_icms: null,
    icms_aliquota: null,
    pis_cst: null,
    cofins_cst: null,
    ibscbs_cst: null,
    ibscbs_class: null,
    unidade: null,
    gtin: null,
    validated_at: null,
  };
}
function stripNulls<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(o).filter(([, v]) => v != null && v !== ""),
  ) as Partial<T>;
}
function itemFrom(
  kind: ItemKind,
  sourceId: string,
  code: string,
  description: string,
  qty: number,
  unitCents: number,
  base: FiscalRule | null,
  over: Partial<FiscalRule> | null,
  additional: string | null,
): SnapshotItem {
  const r = { ...(base ?? emptyRule()), ...(over ? stripNulls(over) : {}) } as FiscalRule;
  const aliq = r.icms_aliquota == null || r.icms_aliquota === "" ? null : String(r.icms_aliquota);
  return {
    n: 0,
    kind,
    source_id: sourceId,
    code,
    description: description.trim().slice(0, 120) || "Produto",
    unit: (r.unidade ?? "UN").trim() || "UN",
    quantity: qty,
    unit_price: centsToDecimal(unitCents),
    gross: centsToDecimal(unitCents * qty),
    discount: "0.00",
    net: centsToDecimal(unitCents * qty),
    ncm: r.ncm,
    cest: r.cest || null,
    origem: r.origem,
    cfop: r.cfop,
    cst_icms: r.cst_icms,
    icms_aliquota: aliq,
    pis_cst: r.pis_cst,
    cofins_cst: r.cofins_cst,
    ibscbs_cst: r.ibscbs_cst,
    ibscbs_class: r.ibscbs_class,
    gtin: r.gtin?.trim() || "SEM GTIN",
    additional_info: additional,
  };
}
// --- Mensagem ao cliente -----------------------------------------------------------------------------------------
export function deliveryMessage(a: {
  clientName: string | null;
  storeName: string;
  saleNumber: number | null;
  totalCents: number;
  link: string;
  homologation: boolean;
}): string {
  const first = a.clientName?.trim().split(/\s+/)[0];
  const head = first ? `Olá, ${first}!` : "Olá!";
  const lines = [
    a.homologation ? "[TESTE — HOMOLOGAÇÃO, SEM VALOR FISCAL]" : null,
    `${head} Sua nota fiscal referente à compra na ${a.storeName} já está disponível.`,
    "",
    `Venda: ${a.saleNumber != null ? `nº ${a.saleNumber}` : "—"}`,
    `Valor: ${(a.totalCents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}`,
    "",
    `Acesse sua nota: ${a.link}`,
    "",
    "Obrigado pela preferência!",
  ];
  return lines.filter((l) => l !== null).join("\n");
}
