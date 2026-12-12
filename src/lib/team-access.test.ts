import { describe, expect, it } from "vitest";
import { inQueue, queuesFor, redirectForRole } from "./team-access";
import { permsFor, type Member } from "./store-context";

const base = {
  can_view_costs: true, can_view_finance: true, can_give_discounts: true, can_approve_evaluations: true, can_manage_inventory: true,
  can_manage_team: true, can_register_sales: true, can_cancel_sales: true, can_register_payments: true, can_reverse_payments: true,
  can_approve_credit: true, can_renegotiate: true, can_view_contracts: true, can_attend_chats: false, can_use_ai: true,
};
const member = (role: string, extra: Record<string, unknown> = {}) => ({ ...base, role, ...extra }) as unknown as Member;

describe("Painel do Vendedor — acesso", () => {
  it("Vendedor só atende conversas, mesmo com outras permissões marcadas", () => {
    const p = permsFor(member("seller"));
    expect(p.attendChats).toBe(true);
    expect(p.attendanceOnly).toBe(true);
    expect([p.viewFinance, p.viewCosts, p.manageTeam, p.registerSales, p.manageInventory, p.useAi, p.redistributeLeads]).toEqual([false, false, false, false, false, false, false]);
  });
  it("proprietário redistribui; gerente só com equipe + atendimento", () => {
    expect(permsFor(member("owner")).redistributeLeads).toBe(true);
    expect(permsFor(member("manager")).redistributeLeads).toBe(false);
    expect(permsFor(member("manager", { can_attend_chats: true })).redistributeLeads).toBe(true);
    expect(permsFor(member("manager", { can_attend_chats: true, can_manage_team: false })).redistributeLeads).toBe(false);
  });
  it("Vendedor fica no Atendimento e no CRM; outras páginas por URL voltam ao Atendimento", () => {
    for (const p of ["/app", "/app/financeiro", "/app/estoque", "/app/configuracoes", "/app/vendas", "/app/atendimentox", "/app/clientesx"]) expect(redirectForRole("seller", p)).toBe("/app/atendimento");
    expect(redirectForRole("seller", "/app/atendimento")).toBeNull();
    expect(redirectForRole("seller", "/app/clientes")).toBeNull();
    expect(redirectForRole("seller", "/app/minhas-vendas")).toBeNull();
    expect(redirectForRole("seller", "/app/privacidade")).toBeNull();
    expect(redirectForRole("manager", "/app/financeiro")).toBeNull();
    expect(redirectForRole("owner", "/app")).toBeNull();
  });
  it("filas: Vendedor tem Meus leads, Sem responsável e Sem resposta; gestão também Todas", () => {
    expect(queuesFor(true)).toEqual(["meus", "sem-responsavel", "sem-resposta"]);
    expect(queuesFor(false)[0]).toBe("todas");
    expect(inQueue("meus", { assigned_to: "u1" }, "u1")).toBe(true);
    expect(inQueue("meus", { assigned_to: null }, "u1")).toBe(false);
    expect(inQueue("sem-responsavel", { assigned_to: null }, "u1")).toBe(true);
    expect(inQueue("sem-responsavel", { assigned_to: "u2" }, "u1")).toBe(false);
  });
});
