import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/lib/admin.functions", () => ({ adminServerStatus: vi.fn() }));

import { UsersTab } from "./PlatformTabs";

const user = (id: string, roles: string[], sole: boolean) => ({
  id,
  email: `${id}@teste.local`,
  email_confirmed: true,
  created_at: "2026-12-01T12:00:00Z",
  last_sign_in_at: null,
  blocked: false,
  roles,
  stores: [
    {
      store_id: `loja-${id}`,
      name: `Loja ${id}`,
      role: sole ? "owner" : "seller",
      sole_owner: sole,
    },
  ],
});

function show(superAdmin = true) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UsersTab superAdmin={superAdmin} selfId="eu" />
    </QueryClientProvider>,
  );
}

describe("Administração → Usuários", () => {
  beforeEach(() => {
    rpc.mockReset();
    rpc.mockImplementation(async (name: string) =>
      name === "admin_users"
        ? {
            data: [
              user("eu", ["admin", "super_admin"], true),
              user("adm", ["admin"], false),
              user("dono", [], true),
            ],
            error: null,
          }
        : { data: null, error: null },
    );
  });
  afterEach(cleanup);

  it("só oferece editar e excluir para contas comuns, e só ao administrador principal", async () => {
    show();
    await screen.findByText("dono@teste.local");
    expect(screen.getAllByRole("button", { name: "Editar" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Excluir" })).toHaveLength(1);
    cleanup();
    show(false);
    await screen.findByText("dono@teste.local");
    expect(screen.queryByRole("button", { name: "Excluir" })).toBeNull();
  });

  it("excluir avisa da loja sem proprietário e exige o e-mail digitado e o motivo", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Excluir" }));
    expect(screen.getByText(/Loja dono fica suspensa e sem proprietário/)).toBeTruthy();
    const confirm = screen.getByRole("button", { name: "Confirmar" }) as HTMLButtonElement;
    const [a, b] = screen.getAllByRole("textbox", { hidden: false });
    expect(confirm.disabled).toBe(true);
    for (const el of [a, b])
      fireEvent.change(el!, {
        target: { value: el!.tagName === "TEXTAREA" ? "conta de teste" : "dono@teste.local" },
      });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("admin_delete_user", {
        _user_id: "dono",
        _suspend_stores: true,
        _reason: "conta de teste",
      }),
    );
  });

  it("editar envia só o que mudou", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Editar" }));
    fireEvent.change(screen.getByLabelText("E-mail de login"), {
      target: { value: "Novo@teste.local" },
    });
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: "e-mail errado" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("admin_update_user", {
        _user_id: "dono",
        _email: "novo@teste.local",
        _roles: {},
        _reason: "e-mail errado",
      }),
    );
  });
});
