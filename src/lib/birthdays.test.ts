import { describe, expect, it } from "vitest";
import {
  birthDateError,
  birthDatesFromSheet,
  birthdayOf,
  birthdayRows,
  greetingText,
  greetingUrl,
  inTab,
  wasGreeted,
  whenLabel,
} from "./birthdays";

describe("aniversários", () => {
  it("acha o aniversário de hoje, o próximo e o recente, também na virada do ano", () => {
    expect(birthdayOf("1990-12-31", "2026-12-31")).toEqual({
      date: "2026-12-31",
      days: 0,
      age: 36,
    });
    expect(birthdayOf("1990-01-02", "2026-12-31")).toEqual({
      date: "2027-01-02",
      days: 2,
      age: 37,
    });
    expect(birthdayOf("1990-12-30", "2027-01-02")).toEqual({
      date: "2026-12-30",
      days: -3,
      age: 36,
    });
    expect(birthdayOf("1990-12-20", "2026-12-31").days).toBe(354);
  });
  it("29/02 comemora em 28/02 nos anos comuns", () => {
    expect(birthdayOf("2000-02-29", "2027-02-28").days).toBe(0);
    expect(birthdayOf("2000-02-29", "2028-02-28").days).toBe(1);
  });
  it("parabéns de um ano não vale para o seguinte", () => {
    expect(wasGreeted("2026-12-31", "2026-12-31")).toBe(true);
    expect(wasGreeted("2027-01-03", "2026-12-31")).toBe(true);
    expect(wasGreeted("2025-12-31", "2026-12-31")).toBe(false);
    expect(wasGreeted(null, "2026-12-31")).toBe(false);
  });
  it("ordena e separa por aba", () => {
    const c = (id: string, birth_date: string) => ({
      id,
      name: id,
      whatsapp: null,
      birth_date,
      birthday_greeted_on: null,
    });
    const rows = birthdayRows(
      [
        c("todos", "1990-06-01"),
        c("hoje", "1990-12-31"),
        c("ontem", "1990-12-30"),
        c("prox", "1990-01-05"),
      ],
      "2026-12-31",
    );
    expect(rows.map((r) => r.id)).toEqual(["ontem", "hoje", "prox", "todos"]);
    const ids = (t: Parameters<typeof inTab>[1]) =>
      rows.filter((r) => inTab(r, t)).map((r) => r.id);
    expect([ids("passados"), ids("hoje"), ids("proximos"), ids("todos").length]).toEqual([
      ["ontem"],
      ["hoje"],
      ["prox"],
      4,
    ]);
    expect([whenLabel(0), whenLabel(1), whenLabel(-3)]).toEqual(["Hoje", "Amanhã", "Há 3 dias"]);
  });
  it("mensagem com o primeiro nome e link do WhatsApp; sem telefone não há link", () => {
    const text = greetingText("MARIA CLARA", "DELUCCA PRIME", 0);
    expect(text).toContain("Oi, Maria! Feliz aniversário!");
    expect(greetingUrl("(31) 99999-0001", text)).toBe(
      `https://wa.me/5531999990001?text=${encodeURIComponent(text)}`,
    );
    expect(greetingUrl(null, text)).toBeNull();
  });
  it("recusa data futura ou absurda e aceita vazia", () => {
    expect([birthDateError("", "2026-12-31"), birthDateError("1990-01-01", "2026-12-31")]).toEqual([
      null,
      null,
    ]);
    expect(birthDateError("2027-01-01", "2026-12-31")).toBeTruthy();
    expect(birthDateError("0199-01-01", "2026-12-31")).toBeTruthy();
  });
  it("planilha: só preenche cliente único pelo telefone e sem data", () => {
    const cl = (id: string, whatsapp: string, birth_date: string | null = null) => ({
      id,
      name: id,
      whatsapp,
      birth_date,
    });
    const clients = [
      cl("ana", "31999990001"),
      cl("bia", "31999990002", "1980-01-01"),
      cl("dup1", "31999990003"),
      cl("dup2", "5531999990003"),
      cl("conflito", "31999990004"),
    ];
    const r = birthDatesFromSheet(
      [
        ["Cliente", "Data Nascimento", "Telefone"],
        ["Ana", "05/03/1991", "(31) 9999-0001"],
        ["Ana", "05/03/1991", "31999990001"],
        ["Bia", "02/02/1981", "31999990002"],
        ["Dup", "01/01/1990", "31999990003"],
        ["C", "01/01/1990", "31999990004"],
        ["C", "02/01/1990", "31999990004"],
        ["Ilegível", "abc", "31999990005"],
        ["Sem data", "", "31999990006"],
      ],
      clients,
      "2026-12-31",
    );
    expect(r).toEqual({
      ok: true,
      updates: [{ id: "ana", name: "ana", birth_date: "1991-03-05" }],
      already: 1,
      skipped: 3,
    });
    expect(birthDatesFromSheet([["Cliente"]], clients, "2026-12-31").ok).toBe(false);
  });
});
