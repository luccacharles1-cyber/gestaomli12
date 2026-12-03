// Prepara a foto do aparelho para o cartão de divulgação: oculta IMEI, número de série e código de
// barras visíveis em etiquetas, sem alterar a foto cadastrada. Tudo roda no navegador (nada é enviado):
// código de barras pela API nativa quando existe + detector de listras; textos por OCR local (tesseract.js).

export type Box = { x: number; y: number; w: number; h: number };
export type OcrWord = { text: string; confidence?: number; bbox: { x0: number; y0: number; x1: number; y1: number } };
export type PreparedPhoto = { canvas: HTMLCanvasElement; hidden: number };

const LABEL_WORD = /^(imei\d?|serial|s\/?n|sn|n[ºo°]?\s*de\s*s[ée]rie|meid|esn)[:#.]?$/i;

/** Token que identifica o aparelho: IMEI/código (8+ dígitos) ou serial Apple (10–12 letras e números). */
export function isSensitiveToken(raw: string): boolean {
  const t = raw.replace(/[^\p{L}\p{N}]/gu, "");
  const digits = t.replace(/\D/g, "");
  if (digits.length >= 8 && digits.length >= t.length * 0.8) return true;
  if (/^[A-Z0-9]{10,12}$/.test(t)) {
    const letters = t.replace(/[^A-Z]/g, "").length;
    if (letters >= 2 && t.length - letters >= 2) return true;
  }
  return false;
}

/** Caixas a ocultar a partir das palavras do OCR: números/seriais e tudo à direita de "IMEI"/"Serial". */
export function sensitiveWordBoxes(words: OcrWord[]): Box[] {
  const ok = words.filter((w) => w.text.trim() && (w.confidence ?? 100) >= 30);
  const out: Box[] = [];
  for (const w of ok) {
    const b = w.bbox;
    if (isSensitiveToken(w.text)) out.push({ x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 });
    if (LABEL_WORD.test(w.text.trim())) {
      const h = b.y1 - b.y0;
      // Palavras da mesma linha, à direita do rótulo (o valor do IMEI/serial).
      const right = ok.filter((o) => o !== w && o.bbox.x0 >= b.x0 && Math.min(o.bbox.y1, b.y1) - Math.max(o.bbox.y0, b.y0) > h * 0.4 && o.bbox.x0 - b.x1 < h * 12);
      const x1 = Math.max(b.x1, ...right.map((o) => o.bbox.x1));
      out.push({ x: b.x0, y: b.y0, w: x1 - b.x0, h });
    }
  }
  return out;
}

/**
 * Detector de código de barras por listras: células com muitas bordas verticais fortes (barras) e
 * poucas horizontais. Agrupa células vizinhas e devolve regiões largas o bastante para ser um código.
 */
export function barcodeBoxes(gray: Uint8ClampedArray | Uint8Array, width: number, height: number, cell = 16): Box[] {
  const cols = Math.floor(width / cell);
  const rows = Math.floor(height / cell);
  const hit = new Uint8Array(cols * rows);
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      let hEdges = 0;
      let vEdges = 0;
      for (let y = cy * cell; y < (cy + 1) * cell - 1; y++) {
        for (let x = cx * cell; x < (cx + 1) * cell - 1; x++) {
          const p = gray[y * width + x]!;
          if (Math.abs(gray[y * width + x + 1]! - p) > 32) hEdges++;
          if (Math.abs(gray[(y + 1) * width + x]! - p) > 32) vEdges++;
        }
      }
      const perRow = hEdges / (cell - 1);
      if (perRow >= 2.5 && vEdges < hEdges * 0.25) hit[cy * cols + cx] = 1;
    }
  }
  // Componentes conectados (8 vizinhos).
  const seen = new Uint8Array(cols * rows);
  const out: Box[] = [];
  for (let i = 0; i < hit.length; i++) {
    if (!hit[i] || seen[i]) continue;
    const stack = [i];
    seen[i] = 1;
    let n = 0, minX = cols, minY = rows, maxX = 0, maxY = 0;
    while (stack.length) {
      const j = stack.pop()!;
      const x = j % cols, y = Math.floor(j / cols);
      n++;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const k = ny * cols + nx;
        if (hit[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
      }
    }
    const wCells = maxX - minX + 1;
    if (n >= 3 && wCells >= 3 && wCells >= (maxY - minY + 1) * 0.8) {
      out.push({ x: minX * cell, y: minY * cell, w: wCells * cell, h: (maxY - minY + 1) * cell });
    }
  }
  return out;
}

/** Aumenta a caixa (margem e os dígitos impressos logo abaixo do código), limitada à imagem. */
export function padBox(b: Box, width: number, height: number, below = 0): Box {
  const px = Math.max(6, b.w * 0.06);
  const py = Math.max(6, b.h * 0.35);
  const x = Math.max(0, b.x - px);
  const y = Math.max(0, b.y - py);
  return { x, y, w: Math.min(width, b.x + b.w + px) - x, h: Math.min(height, b.y + b.h + py + b.h * below) - y };
}

function pixelate(ctx: CanvasRenderingContext2D, b: Box) {
  const w = Math.max(1, Math.round(b.w));
  const h = Math.max(1, Math.round(b.h));
  const block = Math.max(6, Math.round(Math.min(w, h) / 3));
  const small = document.createElement("canvas");
  small.width = Math.max(1, Math.round(w / block));
  small.height = Math.max(1, Math.round(h / block));
  const s = small.getContext("2d")!;
  s.drawImage(ctx.canvas, b.x, b.y, w, h, 0, 0, small.width, small.height);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(small, 0, 0, small.width, small.height, b.x, b.y, w, h);
  ctx.restore();
}

type OcrWorker = { recognize: (img: HTMLCanvasElement) => Promise<{ data: { words?: OcrWord[] } }>; terminate: () => Promise<unknown> };
let worker: Promise<OcrWorker> | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;

async function ocrWords(canvas: HTMLCanvasElement): Promise<OcrWord[]> {
  if (!worker) {
    worker = import("tesseract.js").then((T) => T.createWorker("eng") as unknown as Promise<OcrWorker>);
  }
  const w = await worker;
  if (idle) clearTimeout(idle);
  try {
    const { data } = await w.recognize(canvas);
    return data.words ?? [];
  } finally {
    idle = setTimeout(() => {
      const current = worker;
      worker = null;
      void current?.then((x) => x.terminate());
    }, 60_000);
  }
}

type BarcodeDetectorLike = { detect: (img: CanvasImageSource) => Promise<Array<{ boundingBox: DOMRectReadOnly }>> };

async function nativeBarcodes(canvas: HTMLCanvasElement): Promise<Box[]> {
  const BD = (globalThis as unknown as { BarcodeDetector?: new () => BarcodeDetectorLike }).BarcodeDetector;
  if (!BD) return [];
  try {
    const found = await new BD().detect(canvas);
    return found.map((f) => ({ x: f.boundingBox.x, y: f.boundingBox.y, w: f.boundingBox.width, h: f.boundingBox.height }));
  } catch {
    return [];
  }
}

function grayOf(ctx: CanvasRenderingContext2D, width: number, height: number) {
  const px = ctx.getImageData(0, 0, width, height).data;
  const gray = new Uint8ClampedArray(width * height);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = (px[i]! * 77 + px[i + 1]! * 150 + px[i + 2]! * 29) >> 8;
  return gray;
}

/** OCR de um trecho ampliado da imagem; devolve as caixas sensíveis já nas coordenadas da imagem. */
async function ocrRegion(src: HTMLCanvasElement, r: Box, zoom: number): Promise<Box[]> {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(r.w * zoom));
  c.height = Math.max(1, Math.round(r.h * zoom));
  const x = c.getContext("2d")!;
  x.imageSmoothingQuality = "high";
  x.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
  return sensitiveWordBoxes(await ocrWords(c)).map((b) => ({ x: r.x + b.x / zoom, y: r.y + b.y / zoom, w: b.w / zoom, h: b.h / zoom }));
}

export type RedactReport = { native: number; stripes: number; text: number; ocrError: string | null };

/**
 * Copia a foto (até `maxSide` px) e oculta IMEI/serial/código de barras. A análise roda numa cópia
 * maior (até 3200 px) porque etiquetas costumam ser pequenas; ao achar um código de barras, a etiqueta
 * em volta é lida de novo ampliada.
 */
export async function preparePhoto(blob: Blob, maxSide = 2000): Promise<PreparedPhoto & { report: RedactReport }> {
  const bmp = await createImageBitmap(blob);
  const big = Math.max(bmp.width, bmp.height);
  const aS = Math.min(1, 3200 / big);
  const an = document.createElement("canvas");
  an.width = Math.round(bmp.width * aS);
  an.height = Math.round(bmp.height * aS);
  const actx = an.getContext("2d")!;
  actx.imageSmoothingQuality = "high";
  actx.drawImage(bmp, 0, 0, an.width, an.height);
  const W = an.width, H = an.height;
  const report: RedactReport = { native: 0, stripes: 0, text: 0, ocrError: null };

  const codes: Box[] = [];
  const nat = await nativeBarcodes(an);
  report.native = nat.length;
  codes.push(...nat);
  const stripes = barcodeBoxes(grayOf(actx, W, H), W, H);
  report.stripes = stripes.length;
  codes.push(...stripes);
  const boxes: Box[] = codes.map((b) => padBox(b, W, H, 0.8));

  try {
    // Etiquetas: lê de novo, ampliado, o entorno de cada código de barras.
    for (const b of codes.slice(0, 4)) {
      const r = { x: Math.max(0, b.x - b.w * 0.8), y: Math.max(0, b.y - b.h * 7), w: 0, h: 0 };
      r.w = Math.min(W, b.x + b.w * 1.8) - r.x;
      r.h = Math.min(H, b.y + b.h * 4) - r.y;
      const zoom = Math.min(4, Math.max(1, 900 / Math.max(r.w, 1)));
      const found = await ocrRegion(an, r, zoom);
      report.text += found.length;
      boxes.push(...found.map((f) => padBox(f, W, H)));
    }
    // Foto inteira (IMEI/serial escritos sem código de barras).
    const s = Math.min(1, 2000 / Math.max(W, H));
    const found = await ocrRegion(an, { x: 0, y: 0, w: W, h: H }, s);
    report.text += found.length;
    boxes.push(...found.map((f) => padBox(f, W, H)));
  } catch (e) {
    // Sem OCR (offline, por exemplo): fica a detecção de código de barras.
    report.ocrError = e instanceof Error ? e.message : String(e);
  }
  for (const b of boxes) pixelate(actx, b);

  const oS = Math.min(1, maxSide / Math.max(W, H));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(W * oS);
  canvas.height = Math.round(H * oS);
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(an, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  return { canvas, hidden: boxes.length, report };
}
