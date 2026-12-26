import { describe, expect, it } from "vitest";
import {
  MAX_FILE_BYTES,
  clientFilePath,
  fileError,
  fileSlots,
  lastThreeMonths,
  monthLabel,
  slotKey,
} from "./mdm-files";

describe("documentos do cliente do MDM", () => {
  it("últimos 3 meses fechados, inclusive na virada do ano", () => {
    expect(lastThreeMonths("2026-12-26")).toEqual(["2026-11-01", "2026-10-01", "2026-09-01"]);
    expect(lastThreeMonths("2027-01-31")).toEqual(["2026-12-01", "2026-11-01", "2026-10-01"]);
    expect(monthLabel("2026-03-01")).toBe("março/2026");
  });
  it("itens pedidos e meses antigos já enviados", () => {
    expect(fileSlots("2026-12-26").map((s) => s.key)).toEqual([
      "documento",
      "selfie_documento",
      "comprovante_bancario:2026-11-01",
      "comprovante_bancario:2026-10-01",
      "comprovante_bancario:2026-09-01",
    ]);
    const old = { kind: "comprovante_bancario" as const, ref_month: "2026-05-01" };
    expect(fileSlots("2026-12-26", [old, old]).at(-1)?.key).toBe(slotKey(old));
    expect(fileSlots("2026-12-26", [old, old])).toHaveLength(6);
  });
  it("tipo e tamanho", () => {
    const [doc, selfie] = fileSlots("2026-12-26") as unknown as [
      { accept: string },
      { accept: string },
    ];
    const f = (type: string, size = 10) => ({ name: "a", type, size });
    expect(fileError(f("application/pdf"), doc)).toBeNull();
    expect(fileError(f("application/pdf"), selfie)).toContain("formato");
    expect(fileError(f("image/svg+xml"), doc)).toContain("formato");
    expect(fileError(f("image/jpeg", MAX_FILE_BYTES + 1), doc)).toContain("10 MB");
    expect(fileError(f("image/jpeg", 0), doc)).toContain("vazio");
  });
  it("caminho por loja e cliente", () =>
    expect(clientFilePath("s", "c", "i", "image/jpeg")).toBe("s/c/i.jpg"));
});
