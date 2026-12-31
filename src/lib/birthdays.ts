// Aniversários dos clientes (Vendas → Aniversários). Funções puras: datas em AAAA-MM-DD, no dia de São Paulo.
import { whatsappUrl } from "./crm";
import { MP_HISTORY_COLUMNS, parseDate, phoneKey } from "./sale-history";

export type BirthdayClient = {
  id: string;
  name: string;
  whatsapp: string | null;
  birth_date: string;
  birthday_greeted_on: string | null;
};
export type BirthdayTab = "hoje" | "proximos" | "passados" | "todos";

/** Aniversário de até 7 dias atrás ainda aparece como recente (dá para mandar parabéns atrasado). */
export const LATE_DAYS = 7;
export const NEXT_DAYS = 30;

const DAY = 86_400_000;
const ms = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** Aniversário no ano dado; quem nasceu em 29/02 comemora em 28/02 nos anos comuns. */
export function birthdayIn(birth: string, year: number): string {
  const md = birth.slice(5);
  return `${year}-${md === "02-29" && !isLeap(year) ? "02-28" : md}`;
}

/** Aniversário de referência: o recente (até 7 dias) ou, sem ele, o próximo. `days` negativo = já passou. */
export function birthdayOf(
  birth: string,
  today: string,
): { date: string; days: number; age: number } {
  const year = Number(today.slice(0, 4));
  for (const y of [year - 1, year, year + 1]) {
    const date = birthdayIn(birth, y);
    const days = Math.round((ms(date) - ms(today)) / DAY);
    if (days >= -LATE_DAYS) return { date, days, age: y - Number(birth.slice(0, 4)) };
  }
  throw new Error("Data de nascimento inválida.");
}

/** A marcação de parabéns vale só para o aniversário de referência, não para o do ano seguinte. */
export function wasGreeted(greetedOn: string | null, birthday: string): boolean {
  return !!greetedOn && Math.abs(ms(greetedOn) - ms(birthday)) <= 30 * DAY;
}

export function birthdayRows(clients: BirthdayClient[], today: string) {
  return clients
    .map((c) => {
      const b = birthdayOf(c.birth_date, today);
      return { ...c, ...b, greeted: wasGreeted(c.birthday_greeted_on, b.date) };
    })
    .sort((a, b) => a.days - b.days || a.name.localeCompare(b.name, "pt-BR"));
}
export type BirthdayRow = ReturnType<typeof birthdayRows>[number];

export function inTab(r: { days: number }, tab: BirthdayTab): boolean {
  if (tab === "hoje") return r.days === 0;
  if (tab === "proximos") return r.days > 0 && r.days <= NEXT_DAYS;
  if (tab === "passados") return r.days < 0;
  return true;
}

export function whenLabel(days: number): string {
  if (days === 0) return "Hoje";
  if (days === 1) return "Amanhã";
  if (days === -1) return "Ontem";
  return days > 0 ? `Em ${days} dias` : `Há ${-days} dias`;
}

/** null = válida (vazia é permitida: a data é opcional no cadastro). */
export function birthDateError(value: string, today: string): string | null {
  if (!value) return null;
  return !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01" || value > today
    ? "Data de nascimento inválida."
    : null;
}

/** "MARIA CLARA SOUZA" -> "Maria". */
export function firstName(name: string): string {
  const n = name.trim().split(/\s+/)[0] ?? "";
  return n.charAt(0).toLocaleUpperCase("pt-BR") + n.slice(1).toLocaleLowerCase("pt-BR");
}

export function greetingText(client: string, store: string, days: number): string {
  const late = days < 0 ? "Passou, mas não esquecemos: feliz" : "Feliz";
  return `Oi, ${firstName(client)}! ${late} aniversário! 🎉\n\nToda a equipe da ${store} deseja a você muita saúde, alegria e realizações. Obrigado por fazer parte da nossa história!`;
}

/** Abre a conversa com o texto pronto; quem envia é a pessoa, no WhatsApp. */
export function greetingUrl(phone: string | null, text: string): string | null {
  const url = whatsappUrl(phone);
  return url && `${url}?text=${encodeURIComponent(text)}`;
}

type SheetClient = { id: string; name: string; whatsapp: string | null; birth_date: string | null };

/**
 * Datas de nascimento da planilha de vendas do Mercado Phone para clientes que ainda não têm. O vínculo é só pelo
 * telefone, e só quando um único cliente o usa e a planilha traz uma única data para ele; o resto fica de fora.
 */
export function birthDatesFromSheet(
  rows: unknown[][],
  clients: SheetClient[],
  today: string,
):
  | { ok: false; error: string }
  | {
      ok: true;
      updates: Array<{ id: string; name: string; birth_date: string }>;
      already: number;
      skipped: number;
    } {
  const header = (rows[0] ?? []).map((v) => String(v ?? "").trim());
  const [, birthName, phoneName] = MP_HISTORY_COLUMNS;
  const iBirth = header.indexOf(birthName),
    iPhone = header.indexOf(phoneName);
  if (iBirth < 0 || iPhone < 0)
    return {
      ok: false,
      error: `A planilha precisa ter as colunas "${birthName}" e "${phoneName}".`,
    };
  const dates = new Map<string, Set<string>>();
  let skipped = 0;
  for (const row of rows.slice(1)) {
    const raw = row[iBirth];
    if (raw == null || String(raw).trim() === "") continue;
    const birth = parseDate(raw),
      key = phoneKey(row[iPhone] == null ? null : String(row[iPhone]));
    if (!birth || birthDateError(birth, today) || !key) {
      skipped++;
      continue;
    }
    dates.set(key, (dates.get(key) ?? new Set()).add(birth));
  }
  const byPhone = new Map<string, SheetClient[]>();
  for (const c of clients) {
    const k = phoneKey(c.whatsapp);
    if (k) byPhone.set(k, [...(byPhone.get(k) ?? []), c]);
  }
  const updates: Array<{ id: string; name: string; birth_date: string }> = [];
  let already = 0;
  for (const [key, set] of dates) {
    const found = byPhone.get(key) ?? [];
    if (found.length !== 1 || set.size !== 1) {
      skipped++;
      continue;
    }
    const c = found[0]!;
    if (c.birth_date) already++;
    else updates.push({ id: c.id, name: c.name, birth_date: [...set][0]! });
  }
  return { ok: true, updates, already, skipped };
}
