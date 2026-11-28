import { describe, expect, it } from "vitest";
import { MDM_INTEGRATION, isConfirmedLocked, matchesFilter, matchesSearch } from "./credit-devices";

const row = (op: string, mdm = "nao_configurado", src: string | null = null, at: string | null = null) => ({ op_status: op, mdm_state: mdm, mdm_source: src, mdm_confirmed_at: at });

describe("crediário: aparelhos", () => {
  it("filtros usam o status operacional, e 'Bloqueados' só com confirmação do provedor", () => {
    expect(matchesFilter(row("liberado"), "liberado")).toBe(true);
    expect(matchesFilter(row("em_analise"), "liberado")).toBe(false);
    expect(matchesFilter(row("vendido"), "vendido")).toBe(true);
    expect(matchesFilter(row("vendido", "bloqueado", null, null), "bloqueado")).toBe(false);
    expect(matchesFilter(row("vendido", "bloqueado", "provedor", "2026-11-28T10:00:00Z"), "bloqueado")).toBe(true);
    expect(matchesFilter(row("encerrado"), "todos")).toBe(true);
  });
  it("liberado (apto para venda) é independente do MDM", () => {
    const r = row("liberado", "nao_configurado");
    expect(matchesFilter(r, "liberado")).toBe(true);
    expect(isConfirmedLocked(r)).toBe(false);
  });
  it("busca por modelo, IMEI ou cliente", () => {
    const d = { model: "iPhone 15", imei: "358241234561110", client: "Cliente Teste" };
    expect(matchesSearch("iphone 15", d)).toBe(true);
    expect(matchesSearch("1110", d)).toBe(true);
    expect(matchesSearch("3582-41", d)).toBe(true);
    expect(matchesSearch("cliente", d)).toBe(true);
    expect(matchesSearch("14", { ...d, imei: null })).toBe(false);
    expect(matchesSearch("", d)).toBe(true);
  });
  it("sem integração oficial, os comandos de MDM ficam desligados", () => {
    expect(MDM_INTEGRATION).toBeNull();
  });
});
