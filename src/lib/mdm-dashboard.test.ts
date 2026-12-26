import { describe, expect, it } from "vitest";
import {
  billingSummary, cpfValid, emptyPerson, hint, maskCep, maskCpf, maskPhone, occupiesSlot, personErrors, phoneErrors, slots,
} from "./mdm-dashboard";

describe("vagas do plano", () => {
  it("pendente e gerenciado ocupam vaga; local, falha e encerrado não", () => {
    expect(["local", "pendente", "gerenciado", "falha", "encerrado"].map((s) => occupiesSlot(s as never))).toEqual([false, true, true, false, false]);
    const s = slots([{ enrollment_status: "gerenciado" }, { enrollment_status: "pendente" }, { enrollment_status: "local" }], 10, null);
    expect(s).toMatchObject({ managed: 1, pending: 1, used: 2, free: 8, over: false, near: false });
  });
  it("usa a contagem do fornecedor quando maior, avisa perto do limite e acima dele", () => {
    expect(slots([], 10, 9)).toMatchObject({ used: 9, free: 1, near: true });
    expect(slots([{ enrollment_status: "gerenciado" }, { enrollment_status: "gerenciado" }], 1, null)).toMatchObject({ over: true, free: 0, pct: 100 });
  });
});

describe("financeiro do MDM", () => {
  it("soma em centavos o aberto, o pago, o vencido e o próximo vencimento", () => {
    const r = billingSummary([
      { amount: "99.90", status: "pago", paid_at: "2026-12-01" },
      { amount: "99.90", status: "pendente", due_date: "2026-12-10", paid_at: null },
      { amount: "0.10", status: "pendente", due_date: "2027-01-10", paid_at: null },
      { amount: "50", status: "cancelado", due_date: "2026-11-10", paid_at: null },
    ], "2026-12-26");
    expect(r).toEqual({ openCents: 10000, paidCents: 9990, overdueCents: 9990, nextDue: "2026-12-10" });
  });
});

describe("documentos e máscaras", () => {
  it("CPF só por formato e dígitos verificadores", () => {
    expect(cpfValid("529.982.247-25")).toBe(true);
    expect(cpfValid("529.982.247-24")).toBe(false);
    expect(cpfValid("111.111.111-11")).toBe(false);
    expect(maskCpf("52998224725")).toBe("529.982.247-25");
  });
  it("máscaras de telefone e CEP", () => {
    expect(maskPhone("11988887777")).toBe("(11) 98888-7777");
    expect(maskPhone("1133334444")).toBe("(11) 3333-4444");
    expect(maskCep("01001000")).toBe("01001-000");
  });
  it("lista mostra só o final do serial ou IMEI", () => {
    expect(hint("F2LXK1ABCD12", "356789012345678")).toBe("Série •••CD12");
    expect(hint(null, "356789012345678")).toBe("IMEI •••5678");
  });
});

describe("validação do cadastro", () => {
  it("exige nome e ao menos um contato; o resto é opcional", () => {
    const p = emptyPerson();
    expect(personErrors(p, "cliente", "2026-12-26")).toEqual([
      "Informe o nome completo do cliente.",
      "Informe ao menos um contato do cliente (WhatsApp, telefone ou e-mail).",
    ]);
    expect(personErrors({ ...p, name: "Ana", email: "ana@x.com" }, "cliente", "2026-12-26")).toEqual([]);
    expect(personErrors({ ...p, name: "Ana", whatsapp: "119", cpf: "123" }, "fiador", "2026-12-26")).toEqual([
      "CPF do fiador inválido.", "WhatsApp do fiador inválido.",
    ]);
  });
  it("telefone precisa de modelo e série ou IMEI válidos", () => {
    const f = { model: "", color: "", storage: "", serial_number: "", imei1: "", imei2: "", device_id: "", notes: "" };
    expect(phoneErrors(f)).toEqual(["Informe o modelo do iPhone.", "Informe o número de série ou o IMEI do telefone."]);
    expect(phoneErrors({ ...f, model: "iPhone 13", imei1: "356789012345678", imei2: "356789012345678" })).toEqual(["IMEI 2 igual ao IMEI."]);
    expect(phoneErrors({ ...f, model: "iPhone 13", serial_number: "F2LXK1ABCD12" })).toEqual([]);
  });
});
