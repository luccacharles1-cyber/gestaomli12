/** Tags digitadas separadas por vírgula, sem vazias nem repetidas. */
export function parseTags(text: string): string[] {
  const seen = new Set<string>();
  return text.split(",").map((t) => t.trim()).filter((t) => {
    const k = t.toLowerCase();
    if (!t || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const empty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && !v.length);
/** O jsonb do banco pode devolver as chaves em outra ordem. */
const stable = (v: unknown): string =>
  v && typeof v === "object" && !Array.isArray(v) ? JSON.stringify(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : JSON.stringify(v);

/** Campos diferentes do que está gravado; em cadastro novo (sem `saved`), só os preenchidos. */
export function changedFields<T extends Record<string, unknown>>(values: T, saved?: object): Partial<T> {
  const before = (saved ?? {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(values).filter(([k, v]) => !(empty(v) && empty(before[k])) && (!saved || stable(v) !== stable(before[k])))) as Partial<T>;
}
