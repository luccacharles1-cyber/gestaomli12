// Dashboard do MDM — regras puras (o banco, 0055, é quem valida e decide).
import { toCents } from "@/lib/money";

export type Enrollment = "local" | "pendente" | "gerenciado" | "falha" | "encerrado";
export const ENROLLMENT_LABEL: Record<Enrollment, string> = {
  local: "Cadastro local",
  pendente: "Inscrição pendente",
  gerenciado: "Gerenciado",
  falha: "Falha na inscrição",
  encerrado: "Gerenciamento encerrado",
};
export const ENROLLMENT_HINT: Record<Enrollment, string> = {
  local: "Cadastrado no Gestão MLI. Ainda não inscrito no MDM.",
  pendente: "Inscrição pedida. Ocupa uma vaga até a confirmação ou a retirada.",
  gerenciado: "Gerenciamento confirmado pelo fornecedor ou pela equipe MLI.",
  falha: "A inscrição não foi concluída. Peça de novo ou fale com o suporte.",
  encerrado: "O gerenciamento deste telefone foi encerrado.",
};
export const MODALITY_LABEL = { locacao: "Locação", venda_parcelada: "Venda parcelada", outra: "Outra" } as const;
export type Modality = keyof typeof MODALITY_LABEL;

/** Vagas: "pendente" e "gerenciado" ocupam vaga; cadastro local, falha e encerrado não. */
export const occupiesSlot = (s: Enrollment) => s === "pendente" || s === "gerenciado";

export type MdmPhone = {
  id: string;
  model: string;
  color: string | null;
  storage: string | null;
  serial_number: string | null;
  imei1: string | null;
  imei2: string | null;
  device_id: string | null;
  notes: string | null;
  enrollment_status: Enrollment;
  enrollment_requested_at: string | null;
  status_source: "fornecedor" | "administrador" | null;
  status_updated_at: string | null;
  status_note: string | null;
  supervised: boolean | null;
  ios_version: string | null;
  last_seen_at: string | null;
  last_synced_at: string | null;
  created_at: string;
};
export type MdmContract = {
  id: string;
  client_id: string;
  phone_id: string;
  guarantor_id: string | null;
  modality: Modality;
  status: "ativo" | "encerrado";
  created_at: string;
  modality_note?: string | null;
  ended_at?: string | null;
  reference?: string | null;
  delivered_on?: string | null;
  sale_id?: string | null;
  amount?: number | string | null;
  down_payment?: number | string | null;
  installments?: number | null;
  installment_value?: number | string | null;
  first_due_date?: string | null;
};

export function slots(phones: Pick<MdmPhone, "enrollment_status">[], limit: number, vendorCount: number | null) {
  const managed = phones.filter((p) => p.enrollment_status === "gerenciado").length;
  const pending = phones.filter((p) => p.enrollment_status === "pendente").length;
  const used = Math.max(managed + pending, vendorCount ?? 0);
  const free = Math.max(0, limit - used);
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return { managed, pending, used, free, pct, over: used > limit, near: limit > 0 && used < limit && used / limit >= 0.8 };
}

type Pay = { amount: number | string | null; status: string; due_date?: string | null; paid_at: string | null };
/** Financeiro do serviço MDM (nunca as parcelas dos clientes). Somado em centavos. */
export function billingSummary(payments: Pay[], today: string) {
  let open = 0;
  let paid = 0;
  let overdue = 0;
  let nextDue: string | null = null;
  for (const p of payments) {
    const c = p.amount == null ? 0 : toCents(p.amount);
    if (p.status === "pago") paid += c;
    if (p.status === "pendente") {
      open += c;
      if (p.due_date && p.due_date < today) overdue += c;
      if (p.due_date && (!nextDue || p.due_date < nextDue)) nextDue = p.due_date;
    }
  }
  return { openCents: open, paidCents: paid, overdueCents: overdue, nextDue };
}

// --- Documentos e contatos ---------------------------------------------------------------------------------------
export const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

/** CPF: só formato e dígitos verificadores; não confirma identidade nem crédito. */
export function cpfValid(v: string): boolean {
  const d = digits(v);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const calc = (n: number) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return calc(9) === Number(d[9]) && calc(10) === Number(d[10]);
}
export function maskCpf(v: string) {
  const d = digits(v).slice(0, 11);
  return d.replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d{1,2})$/, "$1-$2");
}
export function maskPhone(v: string) {
  const d = digits(v).slice(0, 11);
  if (d.length <= 2) return d;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}
export function maskCep(v: string) {
  const d = digits(v).slice(0, 8);
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
}
export const phoneValid = (v: string) => digits(v).length === 0 || (digits(v).length >= 10 && digits(v).length <= 11);
export const emailValid = (v: string) => !v.trim() || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim());
export const imeiValid = (v: string) => digits(v).length === 0 || digits(v).length === 15;
export const serialValid = (v: string) => {
  const s = v.replace(/[^A-Za-z0-9]/g, "");
  return s.length === 0 || (s.length >= 8 && s.length <= 14);
};
/** Final do serial/IMEI para listas (nunca o número inteiro). */
export const hint = (serial: string | null, imei: string | null) =>
  serial ? `Série •••${serial.slice(-4)}` : imei ? `IMEI •••${imei.slice(-4)}` : "—";

export type Person = {
  name: string;
  cpf: string;
  birth_date: string;
  whatsapp: string;
  phone2: string;
  email: string;
  cep: string;
  street: string;
  street_number: string;
  complement: string;
  district: string;
  city: string;
  state: string;
  notes: string;
};
export const emptyPerson = (): Person => ({
  name: "", cpf: "", birth_date: "", whatsapp: "", phone2: "", email: "", cep: "", street: "", street_number: "",
  complement: "", district: "", city: "", state: "", notes: "",
});

/** Mesmas regras do banco (mdm_person_check), para avisar antes de enviar. */
export function personErrors(p: Person, who: "cliente" | "fiador", today: string): string[] {
  const e: string[] = [];
  if (!p.name.trim()) e.push(`Informe o nome completo do ${who}.`);
  if (p.cpf && !cpfValid(p.cpf)) e.push(`CPF do ${who} inválido.`);
  if (!phoneValid(p.whatsapp)) e.push(`WhatsApp do ${who} inválido.`);
  if (!phoneValid(p.phone2)) e.push(`Telefone adicional do ${who} inválido.`);
  if (!emailValid(p.email)) e.push(`E-mail do ${who} inválido.`);
  if (!digits(p.whatsapp) && !digits(p.phone2) && !p.email.trim())
    e.push(`Informe ao menos um contato do ${who} (WhatsApp, telefone ou e-mail).`);
  if (p.cep && digits(p.cep).length !== 8) e.push(`CEP do ${who} inválido.`);
  if (p.state && !/^[A-Za-z]{2}$/.test(p.state.trim())) e.push(`Estado (UF) do ${who} inválido.`);
  if (p.birth_date && (p.birth_date > today || p.birth_date < "1900-01-01")) e.push(`Data de nascimento do ${who} inválida.`);
  return e;
}

export type PhoneForm = {
  model: string; color: string; storage: string; serial_number: string; imei1: string; imei2: string; device_id: string; notes: string;
};
export function phoneErrors(p: PhoneForm): string[] {
  const e: string[] = [];
  if (!p.model.trim()) e.push("Informe o modelo do iPhone.");
  if (!p.serial_number.trim() && !digits(p.imei1)) e.push("Informe o número de série ou o IMEI do telefone.");
  if (!serialValid(p.serial_number)) e.push("Número de série inválido.");
  if (!imeiValid(p.imei1)) e.push("IMEI inválido (15 dígitos).");
  if (!imeiValid(p.imei2)) e.push("IMEI 2 inválido (15 dígitos).");
  if (digits(p.imei2) && digits(p.imei2) === digits(p.imei1)) e.push("IMEI 2 igual ao IMEI.");
  return e;
}

export const ACTIVITY_LABEL: Record<string, string> = {
  cliente_cadastrado: "Cliente cadastrado",
  cliente_editado: "Cadastro do cliente alterado",
  fiador_cadastrado: "Fiador cadastrado",
  fiador_editado: "Cadastro do fiador alterado",
  fiador_anonimizado: "Dados do fiador anonimizados",
  telefone_cadastrado: "Telefone cadastrado",
  telefone_editado: "Dados do telefone alterados",
  vinculo_criado: "Telefone vinculado ao cliente",
  vinculo_encerrado: "Vínculo encerrado",
  inscricao_solicitada: "Inscrição no MDM pedida",
  inscricao_retirada: "Pedido de inscrição retirado",
  inscricao_pendente: "Inscrição marcada como pendente",
  inscricao_gerenciado: "Gerenciamento confirmado",
  inscricao_falha: "Falha na inscrição",
  inscricao_encerrado: "Gerenciamento encerrado",
  restricoes_salvas: "Restrições do iPhone alteradas",
  restricoes_politica: "Política da NinjaOne escolhida para as restrições",
  restricoes_aplicadas: "Restrições informadas como aplicadas na NinjaOne",
  bloqueio_politica: "Política de bloqueio da NinjaOne escolhida",
  bloqueio_aplicado: "Perfil de bloqueio informado como aplicado na NinjaOne",
  bloqueio_pedido: "Bloqueio pedido",
  bloqueio_enviado: "Bloqueio aceito pela NinjaOne",
  bloqueio_falhou: "Bloqueio não concluído",
  desbloqueio_pedido: "Desbloqueio pedido",
  desbloqueio_enviado: "Desbloqueio aceito pela NinjaOne",
  desbloqueio_falhou: "Desbloqueio não concluído",
};
export const FIELD_LABEL: Record<string, string> = {
  name: "nome", cpf: "CPF", birth_date: "nascimento", whatsapp: "WhatsApp", phone2: "telefone adicional", email: "e-mail",
  cep: "CEP", street: "rua", street_number: "número", complement: "complemento", district: "bairro", city: "cidade",
  state: "estado", notes: "observações", model: "modelo", color: "cor", storage: "armazenamento", serial_number: "série",
  imei1: "IMEI", imei2: "IMEI 2", device_id: "referência do estoque",
};

// ---- Indicadores das vendas/locações dos clientes (0056: mdm_finance) ----
export type PeriodKey = "mes" | "mes_passado" | "30d" | "ano";
export const PERIOD_LABEL: Record<PeriodKey, string> = { mes: "Este mês", mes_passado: "Mês passado", "30d": "Últimos 30 dias", ano: "Este ano" };
export const MODALITY_FILTER_LABEL = { "": "Todas as vendas", venda_parcelada: "Venda parcelada", locacao: "Locação" } as const;
export type ModalityFilter = keyof typeof MODALITY_FILTER_LABEL;

const iso = (d: Date) => d.toISOString().slice(0, 10);
/** Intervalo [de, até] em datas ISO, a partir de "hoje" (fuso da loja já aplicado em `today`). */
export function periodRange(k: PeriodKey, today: string): { from: string; to: string } {
  const [y, m] = today.split("-").map(Number) as [number, number];
  if (k === "mes") return { from: `${today.slice(0, 7)}-01`, to: today };
  if (k === "ano") return { from: `${y}-01-01`, to: today };
  if (k === "30d") return { from: iso(new Date(Date.parse(`${today}T12:00:00Z`) - 29 * 86_400_000)), to: today };
  const first = new Date(Date.UTC(y, m - 2, 1));
  const last = new Date(Date.UTC(y, m - 1, 0));
  return { from: iso(first), to: iso(last) };
}

export type Installment = {
  id: string; number: number; due_date: string; amount: number | string; paid: number | string; open: number | string;
  status: "aberto" | "parcial"; credit_id: string; sale_id: string; client_id: string; client_name: string;
  client_whatsapp: string | null; phone_id: string; phone_model: string; link_id: string;
};
export type InstallmentState = "atrasada" | "vence_hoje" | "em_dia";
export const INSTALLMENT_STATE_LABEL: Record<InstallmentState, string> = { atrasada: "Em atraso", vence_hoje: "Vence hoje", em_dia: "A vencer" };
export const installmentState = (i: Pick<Installment, "due_date">, today: string): InstallmentState =>
  i.due_date < today ? "atrasada" : i.due_date === today ? "vence_hoje" : "em_dia";

/** Próxima parcela em aberto de cada telefone (a de vencimento mais antigo, inclusive atrasada). */
export function nextInstallmentByPhone(list: Installment[]): Map<string, Installment> {
  const m = new Map<string, Installment>();
  for (const i of [...list].sort((a, b) => a.due_date.localeCompare(b.due_date) || a.number - b.number))
    if (!m.has(i.phone_id)) m.set(i.phone_id, i);
  return m;
}

export type Delinquent = { client_id: string; client_name: string; whatsapp: string | null; cents: number; count: number; oldest: string; days: number; credit_ids: string[] };
/** Inadimplência por cliente: só parcelas vencidas e não pagas; saldo em centavos. */
export function delinquency(list: Installment[], today: string): Delinquent[] {
  const by = new Map<string, Delinquent>();
  for (const i of list) {
    if (i.due_date >= today) continue;
    const d = by.get(i.client_id) ?? { client_id: i.client_id, client_name: i.client_name, whatsapp: i.client_whatsapp, cents: 0, count: 0, oldest: i.due_date, days: 0, credit_ids: [] };
    d.cents += toCents(i.open);
    d.count += 1;
    if (i.due_date < d.oldest) d.oldest = i.due_date;
    if (!d.credit_ids.includes(i.credit_id)) d.credit_ids.push(i.credit_id);
    by.set(i.client_id, d);
  }
  const t = Date.parse(`${today}T12:00:00Z`);
  return [...by.values()].map((d) => ({ ...d, days: Math.round((t - Date.parse(`${d.oldest}T12:00:00Z`)) / 86_400_000) })).sort((a, b) => b.days - a.days || b.cents - a.cents);
}
