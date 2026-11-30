import { describe, it, expect } from "vitest";
import { proposalText, tradeDifference, proposalWhatsApp } from "./trade-proposal";

const NBSP = " ";
const brl = (s: string) => `R$${NBSP}${s}`;

describe("trade proposals", () => {
  it("5800 minus 1800 leaves 4000 payable", () => expect(tradeDifference(580000, 180000)).toBe(400000));
  it("higher used value gives customer a credit", () => expect(tradeDifference(150000, 180000)).toBe(-30000));

  it("cliente paga a diferença", () => {
    expect(proposalText({ used: "iPhone 12 128GB", offered: 180000, desired: "iPhone 15 128GB Preto", price: 400000, available: true })).toBe(
      `Fiz a conta da troca:\n\nO iPhone 15 128GB Preto está por ${brl("4.000,00")}. Com o seu iPhone 12 128GB entrando por ${brl("1.800,00")}, a diferença fica em *${brl("2.200,00")}*.\n\nQuer fechar a troca assim?`,
    );
  });
  it("diferença a favor do cliente informa só o valor", () => {
    const text = proposalText({ used: "iPhone 14 Pro 256GB", offered: 330000, desired: "iPhone 13 128GB Azul", price: 300000, available: true });
    expect(text).toBe(
      `Fiz a conta da troca:\n\nO iPhone 13 128GB Azul está por ${brl("3.000,00")}. Com o seu iPhone 14 Pro 256GB entrando por ${brl("3.300,00")}, fica uma diferença de *${brl("300,00")} a seu favor*.\n\nQuer fechar a troca assim?`,
    );
    expect(text).not.toMatch(/devolu|crédito|credito|reembols/i);
  });
  it("valores iguais", () => {
    expect(proposalText({ used: "iPhone 14 128GB", offered: 300000, desired: "iPhone 13 128GB Azul", price: 300000, available: true })).toContain(
      `entrando por ${brl("3.000,00")}, a troca fica *sem diferença de valor*.`,
    );
  });
  it("fora do estoque troca a pergunta final pela confirmação", () => {
    const text = proposalText({ used: "iPhone 11", offered: 180000, desired: "iPhone 16", price: 580000, available: false });
    expect(text.endsWith("Vou confirmar se temos esse aparelho disponível e te aviso por aqui.")).toBe(true);
    expect(text).not.toContain("Quer fechar a troca assim?");
  });
  it("normaliza espaços vindos de campos vazios do estoque", () => {
    expect(proposalText({ used: " iPhone 11 ", offered: 100000, desired: "iPhone 15  ", price: 200000, available: true })).toContain("O iPhone 15 está por");
  });
  it("sem validade, reserva, conferência presencial ou travessão; um negrito", () => {
    const text = proposalText({ used: "iPhone 12", offered: 180000, desired: "iPhone 15", price: 400000, available: true });
    expect(text).not.toMatch(/validade|reserv|conferência|presencial|[—–]/i);
    expect(text.match(/\*/g)?.length).toBe(2);
  });
  it("opens the registered phone with an encoded draft", () => expect(proposalWhatsApp("proposta", "11987654321")).toBe("https://wa.me/5511987654321?text=proposta"));
});
