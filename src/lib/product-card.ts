// Cartão de divulgação do aparelho (PNG 1080×1350, formato 4:5), gerado no navegador.
// Só dados comerciais: modelo, capacidade, cor, condição, bateria e preço. Nunca custo, IMEI ou serial.
import { formatBRL } from "./money";

export type CardDevice = {
  model: string;
  storage: string | null;
  color: string | null;
  condition: string;
  battery_health: number | null;
  sale_price: number | string | null;
};

/** Imagem desenhável no canvas (logo ou foto já tratada). */
export type CardImage = CanvasImageSource & { width: number; height: number };
export type CardBrand = { name: string; logo: CardImage | null };

export const CARD_W = 1080;
export const CARD_H = 1350;

const NAME_WORDS: Record<string, string> = {
  IPHONE: "iPhone", IPAD: "iPad", IMAC: "iMac", MACBOOK: "MacBook", AIRPODS: "AirPods", APPLE: "Apple", WATCH: "Watch",
  PRO: "Pro", MAX: "Max", PLUS: "Plus", MINI: "mini", AIR: "Air", ULTRA: "Ultra", SE: "SE", SERIES: "Series",
};
const STORAGE_TOKEN = /^\d+\s?(g|gb|t|tb)$/i;

function titleWord(w: string): string {
  if (!w) return w;
  if (/^\d/.test(w)) return w.toUpperCase().replace(/^(\d+)(GB|TB)$/, "$1 $2");
  const lower = w.toLocaleLowerCase("pt-BR");
  return lower.charAt(0).toLocaleUpperCase("pt-BR") + lower.slice(1);
}

/** "IPHONE 15 PRO MAX" → "iPhone 15 Pro Max"; tira a capacidade digitada junto do modelo ("… 256g"). */
export function prettyModel(model: string): string {
  const words = model.trim().split(/\s+/).filter(Boolean);
  while (words.length > 1 && STORAGE_TOKEN.test(words[words.length - 1]!)) words.pop();
  if (words.length > 2 && /^\d+$/.test(words[words.length - 2]!) && /^(gb|tb)$/i.test(words[words.length - 1]!)) words.splice(-2);
  return words.map((w) => NAME_WORDS[w.toUpperCase()] ?? titleWord(w)).join(" ") || "Aparelho";
}

/** "256GB" / "256 gb" → "256 GB". */
export function prettyStorage(storage: string | null): string | null {
  const s = storage?.trim();
  if (!s) return null;
  const m = /^(\d+)\s*(g|gb|t|tb)?$/i.exec(s);
  if (!m) return s;
  const unit = (m[2] ?? "GB").toUpperCase().replace(/^G$/, "GB").replace(/^T$/, "TB");
  return `${m[1]} ${unit}`;
}

/** "TITÂNIO NATURAL" / "preto espacial" → "Titânio Natural" / "Preto Espacial" (de/da/do minúsculos). */
export function prettyColor(color: string | null): string | null {
  const s = color?.trim();
  if (!s) return null;
  return s
    .split(/\s+/)
    .map((w, i) => (i > 0 && /^(de|da|do|das|dos|e)$/i.test(w) ? w.toLowerCase() : titleWord(w)))
    .join(" ");
}

/** Linhas do cartão (função pura, testável). Preço null quando pendente ou zerado. */
export function productCardLines(d: CardDevice) {
  const title = prettyModel(d.model || "");
  const specs = [prettyStorage(d.storage), prettyColor(d.color)].filter(Boolean).join(" · ");
  const battery = d.battery_health != null && d.battery_health > 0 && d.battery_health <= 100 ? `Bateria ${d.battery_health}%` : null;
  const condition = [d.condition === "novo" ? "Novo" : d.condition === "seminovo" ? "Seminovo" : null, battery].filter(Boolean).join(" · ");
  const price =
    d.sale_price != null && String(d.sale_price).trim() !== "" && Number(d.sale_price) > 0 ? formatBRL(d.sale_price) : null;
  return { title, specs, condition, price };
}

/** Maior retângulo com a proporção da foto dentro da área (sem cortar), centralizado. */
export function fitContain(w: number, h: number, box: { x: number; y: number; w: number; h: number }) {
  const s = Math.min(box.w / w, box.h / h);
  const dw = Math.round(w * s);
  const dh = Math.round(h * s);
  return { x: Math.round(box.x + (box.w - dw) / 2), y: Math.round(box.y + (box.h - dh) / 2), w: dw, h: dh };
}

const SERIF = `"Baskerville", "Libre Baskerville", "Georgia", "Times New Roman", serif`;
const SANS = `"Avenir Next", "Montserrat", "Helvetica Neue", "Segoe UI", system-ui, sans-serif`;
const CHAMPAGNE = "#d4bb84";
const PHOTO_BOX = { x: 92, y: 168, w: 896, h: 622 };

function goldFill(ctx: CanvasRenderingContext2D, top: number, bottom: number) {
  const g = ctx.createLinearGradient(0, top, 0, bottom);
  g.addColorStop(0, "#fff1c4");
  g.addColorStop(0.45, "#e9c97c");
  g.addColorStop(1, "#b98a35");
  return g;
}

/** Fundo preto com textura discreta (grão fixo, igual em toda exportação) e vinheta. */
function paintBackground(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = "#0b0b0c";
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  const tile = document.createElement("canvas");
  tile.width = tile.height = 192;
  const t = tile.getContext("2d")!;
  const img = t.createImageData(192, 192);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 40 + Math.floor(rnd() * 60);
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = Math.floor(rnd() * 26);
  }
  t.putImageData(img, 0, 0);
  ctx.fillStyle = ctx.createPattern(tile, "repeat")!;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  const v = ctx.createRadialGradient(CARD_W / 2, CARD_H * 0.45, CARD_W * 0.25, CARD_W / 2, CARD_H * 0.5, CARD_W * 0.95);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(0,0,0,0.55)");
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
}

function hLine(ctx: CanvasRenderingContext2D, x0: number, x1: number, y: number, width = 2) {
  if (x1 - x0 < 24) return;
  ctx.fillStyle = CHAMPAGNE;
  ctx.fillRect(Math.round(x0), Math.round(y - width / 2), Math.round(x1 - x0), width);
}

/** Texto centralizado reduzindo a fonte até caber na largura. Devolve o tamanho usado. */
function fitText(ctx: CanvasRenderingContext2D, text: string, font: (size: number) => string, size: number, min: number, maxW: number) {
  let s = size;
  ctx.font = font(s);
  while (s > min && ctx.measureText(text).width > maxW) ctx.font = font((s -= 2));
  return s;
}

/** Monta o cartão. `photo` deve vir já tratado (etiqueta com IMEI/serial ocultada). */
export async function renderProductCard(d: CardDevice, brand: CardBrand, photo: CardImage | null): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext("2d")!;
  const { title, specs, condition, price } = productCardLines(d);
  const serif = (s: number) => `700 ${s}px ${SERIF}`;
  const sans = (s: number) => `400 ${s}px ${SANS}`;
  try {
    await Promise.all([document.fonts?.load(serif(80)), document.fonts?.load(sans(40))]);
  } catch {
    /* fontes do sistema */
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  paintBackground(ctx);

  // Marca no topo, com filetes dourados dos dois lados.
  const markY = 96;
  let markL = CARD_W / 2;
  let markR = CARD_W / 2;
  if (brand.logo && brand.logo.width > 0 && brand.logo.height > 0) {
    const r = fitContain(brand.logo.width, brand.logo.height, { x: CARD_W / 2 - 230, y: markY - 52, w: 460, h: 104 });
    ctx.drawImage(brand.logo, r.x, r.y, r.w, r.h);
    markL = r.x;
    markR = r.x + r.w;
  } else {
    const name = brand.name.toUpperCase();
    fitText(ctx, name, serif, 64, 36, 460);
    ctx.fillStyle = goldFill(ctx, markY - 46, markY + 20);
    ctx.fillText(name, CARD_W / 2, markY + 22);
    const w = ctx.measureText(name).width;
    markL = CARD_W / 2 - w / 2;
    markR = CARD_W / 2 + w / 2;
  }
  hLine(ctx, 120, markL - 40, markY + 4);
  hLine(ctx, markR + 40, CARD_W - 120, markY + 4);

  // Foto inteira (sem cortar) com moldura fina dourado champanhe.
  if (photo && photo.width > 0 && photo.height > 0) {
    const r = fitContain(photo.width, photo.height, PHOTO_BOX);
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.6)";
    ctx.shadowBlur = 28;
    ctx.fillStyle = "#000";
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.restore();
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(photo, r.x, r.y, r.w, r.h);
    ctx.strokeStyle = CHAMPAGNE;
    ctx.lineWidth = 3;
    ctx.strokeRect(r.x - 1.5, r.y - 1.5, r.w + 3, r.h + 3);
  } else {
    const r = PHOTO_BOX;
    ctx.strokeStyle = CHAMPAGNE;
    ctx.lineWidth = 3;
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    fitText(ctx, title, serif, 96, 48, r.w - 120);
    ctx.fillStyle = goldFill(ctx, r.y + r.h / 2 - 60, r.y + r.h / 2 + 20);
    ctx.fillText(title, CARD_W / 2, r.y + r.h / 2 + 30);
  }

  // Modelo, especificações, filete e preço.
  let y = 912;
  fitText(ctx, title, serif, 88, 52, 960);
  ctx.fillStyle = goldFill(ctx, y - 70, y + 8);
  ctx.fillText(title, CARD_W / 2, y);
  ctx.fillStyle = "#efe9dc";
  for (const line of [specs, condition].filter(Boolean)) {
    y += line === specs ? 84 : 62;
    fitText(ctx, line, sans, 44, 30, 940);
    ctx.fillText(line, CARD_W / 2, y);
  }
  if (price) {
    const lineY = Math.max(y + 62, 1118);
    hLine(ctx, 270, CARD_W - 270, lineY, 2);
    const py = Math.min(lineY + 140, CARD_H - 58);
    fitText(ctx, price, serif, 124, 72, 900);
    ctx.fillStyle = goldFill(ctx, py - 96, py + 10);
    ctx.fillText(price, CARD_W / 2, py);
  }

  const blob: Blob = await new Promise((res, rej) =>
    canvas.toBlob((b) => (b ? res(b) : rej(new Error("Falha ao gerar a imagem."))), "image/png"),
  );
  return new File([blob], `${prettyModel(d.model || "aparelho").replace(/\s+/g, "-")}-orcamento.png`, { type: "image/png" });
}
