import { describe, expect, it } from "vitest";
import { classifyReturns, localDateISO, needsApproval, nextBusinessDayISO, returnAtISO, suggestedCents, whatsappUrl } from "./crm";

describe("avaliação de usados", () => {
  it("soma ajustes fixos ao valor de referência", () => {
    expect(suggestedCents("2000.00", ["-150.00", "-200.00"])).toBe(165000);
  });
  it("nunca sugere valor negativo", () => {
    expect(suggestedCents("100.00", ["-300.00"])).toBe(0);
  });
  it("sem referência exige aprovação", () => {
    expect(suggestedCents(null, [])).toBeNull();
    expect(needsApproval(null, 100000)).toBe(true);
  });
  it("valor acima do sugerido exige aprovação; igual ou abaixo não", () => {
    expect(needsApproval(165000, 165001)).toBe(true);
    expect(needsApproval(165000, 165000)).toBe(false);
  });
});

describe("whatsapp", () => {
  it("adiciona DDI do Brasil", () => {
    expect(whatsappUrl("(11) 98888-7777")).toBe("https://wa.me/5511988887777");
    expect(whatsappUrl("123")).toBeNull();
  });
});

describe("meus retornos", () => {
  it("próximo dia útil pula o fim de semana", () => {
    expect(nextBusinessDayISO("2026-11-26")).toBe("2026-11-27"); // qui → sex
    expect(nextBusinessDayISO("2026-11-27")).toBe("2026-11-30"); // sex → seg
    expect(nextBusinessDayISO("2026-11-28")).toBe("2026-11-30"); // sáb → seg
    expect(nextBusinessDayISO("2026-11-29")).toBe("2026-11-30"); // dom → seg
  });
  it("09:00 de São Paulo continua no mesmo dia local", () => {
    expect(returnAtISO("2026-11-30")).toBe("2026-11-30T12:00:00.000Z");
    expect(localDateISO("2026-12-01T02:30:00Z")).toBe("2026-11-30");
  });
  it("separa hoje, atrasados e sem retorno; ignora ganhas, perdidas e de outros vendedores", () => {
    const me = "u1";
    const opps = [
      { id: "a", owner_id: me, stage: "proposta" }, { id: "b", owner_id: me, stage: "negociacao" },
      { id: "c", owner_id: me, stage: "atendimento" }, { id: "d", owner_id: me, stage: "concluida" },
      { id: "e", owner_id: me, stage: "perdida" }, { id: "f", owner_id: "u2", stage: "proposta" }, { id: "g", owner_id: me, stage: "proposta" },
    ];
    const tasks = [
      { id: "t1", opportunity_id: "a", due_at: returnAtISO("2026-11-30"), done_at: null },
      { id: "t2", opportunity_id: "b", due_at: returnAtISO("2026-11-27"), done_at: null },
      { id: "t3", opportunity_id: "c", due_at: returnAtISO("2026-11-20"), done_at: "2026-11-20T15:00:00Z" },
      { id: "t4", opportunity_id: "d", due_at: returnAtISO("2026-11-20"), done_at: null },
      { id: "t5", opportunity_id: "g", due_at: returnAtISO("2026-12-03"), done_at: null },
    ];
    const r = classifyReturns(opps, tasks, me, "2026-11-30");
    expect(r.hoje.map((x) => x.task?.id)).toEqual(["t1"]);
    expect(r.atrasados.map((x) => x.task?.id)).toEqual(["t2"]);
    expect(r.semRetorno.map((x) => x.opp.id)).toEqual(["c"]);
    expect(r.futuros.map((x) => x.task?.id)).toEqual(["t5"]);
  });
});
