import type { PdfCell, PdfLine } from "./pdf-import";

/** Pedaço de texto com posição (unidades do PDF; y cresce para baixo). */
export type TextItem = { str: string; x: number; y: number; w: number; h: number };

/**
 * Junta os pedaços de texto de uma página em linhas (mesma altura) e colunas (pedaços próximos viram uma
 * célula; um espaço grande separa células). Serve tanto para o texto do PDF quanto para as palavras do OCR.
 */
export function itemsToLines(page: number, items: TextItem[]): PdfLine[] {
  const its = items.filter((i) => i.str.trim()).sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: TextItem[][] = [];
  for (const it of its) {
    const row = rows[rows.length - 1];
    const tol = Math.max(2, Math.min(it.h, row?.[0]?.h ?? it.h) * 0.45);
    if (row && Math.abs(row[0]!.y - it.y) <= tol) row.push(it);
    else rows.push([it]);
  }
  return rows.map((row, index) => {
    const sorted = row.sort((a, b) => a.x - b.x);
    const cells: PdfCell[] = [];
    for (const it of sorted) {
      const last = cells[cells.length - 1];
      const charW = it.str.length ? it.w / it.str.length : it.h * 0.5;
      const gap = last ? it.x - (last.x + last.w) : Infinity;
      if (last && gap < Math.max(3, charW * 1.6)) {
        last.text = `${last.text}${gap > charW * 0.25 ? " " : ""}${it.str}`.replace(/\s+/g, " ");
        last.w = it.x + it.w - last.x;
      } else cells.push({ x: it.x, w: it.w, text: it.str.replace(/\s+/g, " ").trim() });
    }
    const clean = cells.map((c) => ({ ...c, text: c.text.trim() })).filter((c) => c.text);
    return { page, index, y: row[0]!.y, text: clean.map((c) => c.text).join(" "), cells: clean };
  });
}
