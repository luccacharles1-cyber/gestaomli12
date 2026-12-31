/** Preenchimento do cadastro de aparelho pelo IMEI: tipos e leitura dos dados (funções puras, sem rede). */
import { isValidImei } from "./imei";
import { parseDeviceName } from "./stock-migration";

export const AUTOFILL_FIELDS = ["imei2", "model", "storage", "color", "serial_number", "category", "brand"] as const;
export type AutofillField = (typeof AUTOFILL_FIELDS)[number];
export type AutofillData = Partial<Record<AutofillField, string>>;

/**
 * `origem`: mercado_phone = item do estoque de lá com o mesmo IMEI; consulta = serviço externo;
 * modelo = só o modelo, por outro aparelho da loja com os mesmos 8 primeiros dígitos (TAC).
 */
export type AutofillResult = {
  origem: "cadastrado" | "mercado_phone" | "consulta" | "modelo" | "nada";
  data: AutofillData;
  aviso: string | null;
};

const COLORS: Record<string, string> = {
  "BLACK TITANIUM": "Titânio Preto", "WHITE TITANIUM": "Titânio Branco", "BLUE TITANIUM": "Titânio Azul",
  "NATURAL TITANIUM": "Titânio Natural", "DESERT TITANIUM": "Titânio Deserto",
  "SPACE GRAY": "Cinza Espacial", "SPACE GREY": "Cinza Espacial", "SPACE BLACK": "Preto Espacial", "MIDNIGHT GREEN": "Verde Meia-noite",
  "PACIFIC BLUE": "Azul Pacífico", "SIERRA BLUE": "Azul Sierra", "ALPINE GREEN": "Verde Alpino", "DEEP PURPLE": "Roxo Profundo",
  "ROSE GOLD": "Ouro Rosa", "PRODUCT RED": "Vermelho",
  BLACK: "Preto", WHITE: "Branco", BLUE: "Azul", GREEN: "Verde", RED: "Vermelho", PINK: "Rosa", PURPLE: "Roxo", YELLOW: "Amarelo",
  GOLD: "Dourado", SILVER: "Prateado", GRAPHITE: "Grafite", MIDNIGHT: "Meia-noite", STARLIGHT: "Estelar", CORAL: "Coral",
  TEAL: "Verde-azulado", ULTRAMARINE: "Ultramarino",
};
const MODEL_WORD = /^(\d{1,2}[A-Z]?|X|XR|XS|SE|AIR|PRO|MAX|PLUS|MINI|2ND|3RD|GEN)$/;

/** Descrição da Apple ("IPHONE 13 PRO MAX SIERRA BLUE 256GB-USA"). Cor desconhecida fica de fora, nunca adivinhada. */
export function parseAppleDesc(desc: string): AutofillData {
  const text = desc.toUpperCase().replace(/[(),[\]]/g, " ").replace(/\s+/g, " ").trim();
  const out: AutofillData = {};
  const cap = /\b(\d{2,4}) ?GB\b|\b(\d) ?TB\b/.exec(text);
  if (cap) out.storage = cap[1] ? `${cap[1]} GB` : `${cap[2]} TB`;
  const words = (cap ? text.slice(0, cap.index) : text.replace(/-[A-Z]{3}$/, "")).trim().split(" ");
  if (words[0] !== "IPHONE") return out;
  let n = 1;
  while (n < words.length && MODEL_WORD.test(words[n]!)) n++;
  if (n === 1) return out;
  out.model = ["iPhone", ...words.slice(1, n).map((w) => (/^(PRO|MAX|PLUS|MINI|AIR|GEN)$/.test(w) ? w[0] + w.slice(1).toLowerCase() : /^\d+E$/.test(w) ? w.toLowerCase() : w))].join(" ");
  out.category = "iPhone";
  out.brand = "Apple";
  const color = COLORS[words.slice(n).join(" ")];
  if (color) out.color = color;
  return out;
}

const otherImei = (typed: string, ...list: unknown[]) => list.map((v) => String(v ?? "").replace(/\D/g, "")).find((v) => v !== typed && isValidImei(v));

/** Propriedades do IMEIcheck.net. Todas são opcionais; `imei` diferente do digitado invalida a resposta. */
export function fromProviderProperties(imei: string, props: Record<string, unknown>): AutofillData {
  const p = new Map(Object.entries(props).map(([k, v]) => [k.toLowerCase().replace(/[^a-z0-9]/g, ""), v]));
  const returned = [p.get("imei"), p.get("imei2")].map((v) => String(v ?? "").replace(/\D/g, "")).filter(Boolean);
  if (returned.length && !returned.includes(imei)) return {};
  const out = parseAppleDesc(String(p.get("modeldesc") ?? ""));
  if (!out.model) {
    const byName = parseAppleDesc(String(p.get("devicename") ?? ""));
    for (const k of ["model", "storage", "color", "category", "brand"] as const) if (!out[k] && byName[k]) out[k] = byName[k];
  }
  const second = otherImei(imei, p.get("imei"), p.get("imei2"));
  if (second) out.imei2 = second;
  const serial = String(p.get("serial") ?? p.get("serialnumber") ?? "").trim();
  if (/^[A-Za-z0-9]{8,14}$/.test(serial)) out.serial_number = serial.toUpperCase();
  return out;
}

type MpItem = { imei?: unknown; imei2?: unknown; serialNumber?: unknown; aparelhoDescricao?: unknown; nome?: unknown; descricao?: unknown };
/** Item do estoque do Mercado Phone com exatamente este IMEI (1 ou 2). */
export function fromMercadoPhone(imei: string, items: MpItem[]): AutofillData | null {
  const it = items.find((i) => [i.imei, i.imei2].some((v) => String(v ?? "").replace(/\D/g, "") === imei));
  if (!it) return null;
  const text = String(it.aparelhoDescricao || it.nome || it.descricao || "").trim();
  if (!text) return null;
  const { model, storage, color } = parseDeviceName(text);
  const out: AutofillData = { model };
  if (storage) out.storage = storage;
  if (color) out.color = color;
  const second = otherImei(imei, it.imei, it.imei2);
  if (second) out.imei2 = second;
  const serial = String(it.serialNumber ?? "").trim();
  if (serial) out.serial_number = serial;
  return out;
}

/** Um TAC pertence a um só modelo: usa o da loja apenas quando todos os aparelhos com esse TAC concordam. */
export function fromSameTac(rows: Array<{ model: string; category: string | null; brand: string | null }>): AutofillData | null {
  const first = rows[0];
  if (!first || new Set(rows.map((r) => r.model.trim().toUpperCase().replace(/\s+/g, " "))).size !== 1) return null;
  return { model: first.model.trim(), ...(first.category ? { category: first.category } : {}), ...(first.brand ? { brand: first.brand } : {}) };
}

/**
 * Aplica o resultado: só campos vazios ou que ainda têm o valor padrão/preenchido antes por esta função (`auto`).
 * O que a pessoa digitou nunca é trocado.
 */
export function applyAutofill<T extends Record<AutofillField, string>>(form: T, auto: AutofillData, defaults: AutofillData, data: AutofillData): { form: T; auto: AutofillData } {
  const next = { ...form };
  const nextAuto: AutofillData = {};
  for (const k of AUTOFILL_FIELDS) {
    const base = defaults[k] ?? "";
    if (form[k].trim() && form[k] !== base && form[k] !== auto[k]) continue;
    const value = data[k];
    (next as Record<AutofillField, string>)[k] = value ?? base;
    if (value) nextAuto[k] = value;
  }
  return { form: next, auto: nextAuto };
}
