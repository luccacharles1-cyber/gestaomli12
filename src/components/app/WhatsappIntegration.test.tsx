/* eslint-disable @typescript-eslint/no-explicit-any */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { ATTENTION_MESSAGE } from "@/lib/whatsapp-health";

const s = vi.hoisted(() => ({
  conn: null as Record<string, unknown> | null,
  role: "owner",
  connect: vi.fn(),
}));
vi.mock("@/lib/store-context", () => ({
  useStore: () => ({ store: { id: "loja-a" }, member: { role: s.role } }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: s.conn }) };
      return q;
    },
  },
}));
vi.mock("@/lib/whatsapp.functions", () => ({
  connectWhatsapp: "connect",
  whatsappDiagnostics: "diag",
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: string) =>
    fn === "connect"
      ? s.connect
      : async () => ({
          valid: true,
          expiresAt: null,
          canSend: ["W1"],
          accounts: [
            {
              wabaId: "W1",
              appSubscribed: true,
              numbers: [
                {
                  id: "111",
                  display: "+55 31 9208-4578",
                  name: "Loja A",
                  coexistence: true,
                  linkedElsewhere: false,
                },
              ],
            },
          ],
        }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import { WhatsappIntegration } from "./WhatsappIntegration";

const base = {
  id: "c1",
  store_id: "loja-a",
  phone_number_id: "111",
  display_phone: "+55 31 9208-4578",
  verified_name: "Loja A",
  mode: "producao",
  details: { is_on_biz_app: true },
  last_error: null,
  checked_at: "2026-12-28T12:00:00Z",
  validated_at: null,
  validation: null,
  last_event: "ACCOUNT_RECONNECTED",
  last_event_at: "2026-11-30T17:39:27Z",
  last_event_received_at: "2026-11-30T17:39:27Z",
};
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WhatsappIntegration />
    </QueryClientProvider>,
  );

beforeEach(() => {
  s.role = "owner";
  s.connect.mockReset();
});

it("aguardando verificação: mostra o aviso e verifica no servidor", async () => {
  s.conn = { ...base, status: "revalidar" };
  show();
  expect(await screen.findByText(ATTENTION_MESSAGE)).toBeInTheDocument();
  expect(screen.queryByText(/ACCOUNT_OFFBOARDED/)).toBeNull();
  s.connect.mockResolvedValue({
    status: "conectado",
    outcome: "ok",
    message: "Conexão verificada na Meta.",
    warnings: [],
    nextStep: "",
  });
  fireEvent.click(screen.getByText("Verificar conexão"));
  expect(await screen.findByText("Conexão verificada")).toBeInTheDocument();
  expect(s.connect).toHaveBeenCalledWith({ data: { storeId: "loja-a" } });
});
it("falha mostra o motivo e o que fazer", async () => {
  s.conn = { ...base, status: "conectado" };
  show();
  await screen.findByText("Verificar conexão");
  s.connect.mockResolvedValue({
    status: "token_invalido",
    outcome: "falha",
    message: "O token da Meta não é válido.",
    nextStep: "Gere um novo token.",
  });
  fireEvent.click(screen.getByText("Verificar conexão"));
  expect(await screen.findByText("A conexão não foi confirmada")).toBeInTheDocument();
  expect(screen.getByText("Gere um novo token.")).toBeInTheDocument();
});
it("conectado: evento histórico fica só nos detalhes, sem aviso de falha", async () => {
  s.conn = {
    ...base,
    status: "conectado",
    last_event: "ACCOUNT_OFFBOARDED",
    validated_at: "2026-12-28T12:00:00Z",
  };
  show();
  await screen.findByText("Conectado");
  expect(screen.queryByText(ATTENTION_MESSAGE)).toBeNull();
  expect(screen.getByText("ACCOUNT_OFFBOARDED").closest("details")).not.toBeNull();
});
it("cancelar a reconexão não chama o servidor", async () => {
  s.conn = { ...base, status: "desconectado" };
  show();
  fireEvent.click(await screen.findByText("Reconectar WhatsApp"));
  fireEvent.click(screen.getByText("Cancelar"));
  expect(screen.getByText("Reconexão cancelada")).toBeInTheDocument();
  expect(s.connect).not.toHaveBeenCalled();
});
it("reconectar envia o número atual da loja", async () => {
  s.conn = { ...base, status: "desconectado" };
  show();
  fireEvent.click(await screen.findByText("Reconectar WhatsApp"));
  s.connect.mockResolvedValue({
    status: "conectado",
    outcome: "ok",
    message: "ok",
    warnings: [],
    nextStep: "",
  });
  fireEvent.click(screen.getByRole("button", { name: "Reconectar" }));
  await waitFor(() =>
    expect(s.connect).toHaveBeenCalledWith({ data: { storeId: "loja-a", phoneNumberId: "111" } }),
  );
});
it("quem não é dono vê o aviso, mas não os botões", async () => {
  s.role = "manager";
  s.conn = { ...base, status: "desconectado" };
  show();
  expect(await screen.findByText(ATTENTION_MESSAGE)).toBeInTheDocument();
  expect(screen.queryByText("Verificar conexão")).toBeNull();
  expect(screen.queryByText("Reconectar WhatsApp")).toBeNull();
});
