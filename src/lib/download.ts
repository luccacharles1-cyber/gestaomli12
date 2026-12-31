/** Texto que o Excel não interpreta como fórmula. */
export const safeCell = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
type Table = Array<Array<string | number>>;

export function csvText(table: Table): string {
  const cell = (v: string | number) => `"${(typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(2).replace(".", ",")) : safeCell(v)).replace(/"/g, '""')}"`;
  return "\ufeff" + table.map((l) => l.map(cell).join(";")).join("\r\n");
}
export async function xlsxBlob(table: Table, sheet: string): Promise<Blob> {
  const XLSX = await import("xlsx");
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(table), sheet);
  return new Blob([XLSX.write(book, { bookType: "xlsx", type: "array" }) as ArrayBuffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
