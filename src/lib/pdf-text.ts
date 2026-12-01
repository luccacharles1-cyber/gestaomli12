// Leitura de PDF no navegador (nada é enviado para fora): texto com posição pelo pdf.js e, nas páginas
// sem texto (PDF escaneado), OCR local com tesseract.js em português.
import type { PdfPage } from "./pdf-import";
import { itemsToLines, type TextItem } from "./pdf-lines";

type OcrWorker = {
  recognize: (img: HTMLCanvasElement) => Promise<{
    data: {
      confidence: number;
      words: Array<{ text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }>;
    };
  }>;
  terminate: () => Promise<unknown>;
};

export type ExtractProgress = { page: number; pages: number; step: "texto" | "ocr" };

export async function sha256File(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function extractPdf(
  file: File,
  onProgress?: (p: ExtractProgress) => void,
  opts: { forceOcrPages?: number[] } = {},
): Promise<PdfPage[]> {
  const pdfjs = await import("pdfjs-dist");
  const worker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = worker;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages: PdfPage[] = [];
  let ocr = null as OcrWorker | null;
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      onProgress?.({ page: n, pages: doc.numPages, step: "texto" });
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: TextItem[] = [];
      for (const it of content.items) {
        if (!("str" in it) || !it.str.trim()) continue;
        const [, , , d, e, f] = it.transform as number[];
        const h = Math.abs(d!) || it.height || 8;
        items.push({ str: it.str, x: e!, y: viewport.height - f! - h, w: it.width, h });
      }
      const chars = items.reduce((t, i) => t + i.str.trim().length, 0);
      if (chars >= 20 && !opts.forceOcrPages?.includes(n)) {
        pages.push({
          page: n,
          lines: itemsToLines(n, items),
          source: "texto",
          confidence: null,
          chars,
        });
        continue;
      }
      // Página escaneada: OCR local (português).
      onProgress?.({ page: n, pages: doc.numPages, step: "ocr" });
      if (!ocr) {
        const T = await import("tesseract.js");
        ocr = (await T.createWorker("por")) as unknown as OcrWorker;
      }
      const scale = 2.5;
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      await page.render({ canvasContext: canvas.getContext("2d")!, viewport: vp }).promise;
      const { data } = await ocr!.recognize(canvas);
      const words: TextItem[] = (data.words ?? []).map((w) => ({
        str: w.text,
        x: w.bbox.x0 / scale,
        y: w.bbox.y0 / scale,
        w: (w.bbox.x1 - w.bbox.x0) / scale,
        h: (w.bbox.y1 - w.bbox.y0) / scale,
      }));
      pages.push({
        page: n,
        lines: itemsToLines(n, words),
        source: "ocr",
        confidence: data.confidence ?? null,
        chars: words.reduce((t, w) => t + w.str.length, 0),
      });
    }
  } finally {
    if (ocr) await (ocr as OcrWorker).terminate();
    await doc.destroy();
  }
  return pages;
}
