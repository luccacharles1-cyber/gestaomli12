import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import type { Device } from "@/lib/devices";
import { DeviceForm } from "./DeviceForm";

const state = vi.hoisted(() => ({ writes: [] as Array<{ table: string; op: string; values: Record<string, unknown> }>, viewCosts: true, lookup: vi.fn() }));
vi.mock("@tanstack/react-start", async (o) => ({ ...(await o<object>()), useServerFn: () => state.lookup }));
vi.mock("@/lib/imei-autofill.functions", () => ({ deviceByImei: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/store-context", () => ({ useStore: () => ({ store: { id: "loja" }, member: { role: "owner" }, perms: { viewCosts: state.viewCosts, manageInventory: true } }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      const result = { data: table === "clients" ? [{ id: "c", name: "MARCELA" }] : { id: "novo-id" }, error: null };
      const q: Record<string, unknown> = { then: (ok: (v: unknown) => void) => ok(result) };
      for (const m of ["select", "eq", "order", "single"]) q[m] = () => q;
      for (const op of ["insert", "update", "upsert"]) q[op] = (values: Record<string, unknown>) => { state.writes.push({ table, op, values }); return q; };
      return q;
    },
  },
}));

const device = {
  id: "d1", store_id: "loja", model: "IPHONE 16 PRO", category: "Celular", brand: "APPLE", storage: "128GB", color: "TITÂNIO PRETO", condition: "seminovo",
  imei1: null, imei2: null, serial_number: "SERIE1", internal_code: null, external_ref: "mp:1", battery_health: 92, sale_price: 4600, min_price: null, status: "disponivel",
  origin_name: "MARCELA", acquired_at: "2026-12-31", test_checklist: {}, notes: null, created_at: "2026-12-31T10:00:00Z",
} as unknown as Device;
const costs = { purchase_cost: 3700, freight_cost: 0, other_costs: 0 };
const show = (props: Partial<Parameters<typeof DeviceForm>[0]> = {}) => {
  const onSaved = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}><DeviceForm device={device} costs={costs} onSaved={onSaved} {...props} /></QueryClientProvider>);
  return onSaved;
};
beforeEach(() => { state.writes = []; state.viewCosts = true; state.lookup.mockReset(); });

it("abre com as seções fechadas e o resumo preenchido", () => {
  show();
  expect(screen.getByRole("button", { name: /Dados do aparelho/ })).toHaveTextContent("128GB · Seminovo · Bateria 92%");
  expect(screen.getByText("19,57%")).toBeInTheDocument();
  expect(screen.getByLabelText("Mark-up (%)")).toHaveValue("24,32");
});

it("mark-up recalcula a venda e grava só o que mudou", async () => {
  const onSaved = show();
  fireEvent.change(screen.getByLabelText("Mark-up (%)"), { target: { value: "50" } });
  expect(screen.getByLabelText("Valor de venda")).toHaveValue("5.550,00");
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("novo-id"));
  expect(state.writes).toEqual([{ table: "devices", op: "update", values: { sale_price: 5550 } }]);
});

it("custo alterado grava só os custos", async () => {
  const onSaved = show();
  fireEvent.change(screen.getByLabelText("Valor de custo"), { target: { value: "3.800,00" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("d1"));
  expect(state.writes.map((w) => w.table)).toEqual(["device_costs"]);
  expect(state.writes[0]!.values).toMatchObject({ purchase_cost: 3800 });
});

it("valor inválido não grava nada", () => {
  show();
  fireEvent.change(screen.getByLabelText("Valor de venda"), { target: { value: "abc" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  expect(state.writes).toEqual([]);
});

it("sem permissão de custos não mostra custo, margem nem a aba", () => {
  state.viewCosts = false;
  show({ costs: null });
  expect(screen.queryByLabelText("Valor de custo")).toBeNull();
  expect(screen.queryByText("Margem sobre a venda")).toBeNull();
  expect(screen.queryByRole("tab", { name: "Despesas e custos" })).toBeNull();
});

it("duplicar cria outro aparelho sem o que identifica a unidade", async () => {
  const onSaved = show({ copy: true });
  fireEvent.click(screen.getByRole("button", { name: "Cadastrar aparelho" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  const created = state.writes[0]!;
  expect(created.op).toBe("insert");
  expect(created.values).toMatchObject({ model: "IPHONE 16 PRO", store_id: "loja", status: "em_conferencia" });
  for (const k of ["serial_number", "imei1", "origin_name", "external_ref"]) expect(created.values).not.toHaveProperty(k);
});

const IMEI = "356735111052198", IMEI2 = "490154203237518";
const typeImei = (v: string) => fireEvent.change(screen.getByLabelText("IMEI"), { target: { value: v } });

it("cadastro novo: IMEI completo preenche o IMEI 2 e o aparelho, sem trocar o que foi digitado", async () => {
  state.lookup.mockResolvedValue({ origem: "consulta", aviso: null, data: { imei2: IMEI2, model: "iPhone 13", storage: "128 GB", color: "Rosa", serial_number: "ABCDEFGH12" } });
  show({ device: undefined, costs: undefined });
  fireEvent.change(screen.getByLabelText("Cor"), { target: { value: "Minha cor" } });
  typeImei(IMEI.slice(0, 14));
  expect(state.lookup).not.toHaveBeenCalled();
  typeImei(IMEI);
  await waitFor(() => expect(screen.getByLabelText("IMEI 2")).toHaveValue(IMEI2));
  expect(state.lookup).toHaveBeenCalledExactlyOnceWith({ data: { storeId: "loja", imei: IMEI } });
  expect(screen.getByLabelText(/Modelo do aparelho/)).toHaveValue("iPhone 13");
  expect(screen.getByLabelText("Cor")).toHaveValue("Minha cor");
  expect(state.writes).toEqual([]);
  // Trocar o IMEI tira o que veio do anterior.
  typeImei(IMEI.slice(0, 10));
  expect(screen.getByLabelText("IMEI 2")).toHaveValue("");
  expect(screen.getByLabelText("Cor")).toHaveValue("Minha cor");
});

it("resposta atrasada de um IMEI trocado é ignorada", async () => {
  let answer!: (v: unknown) => void;
  state.lookup.mockReturnValueOnce(new Promise((r) => { answer = r; }));
  show({ device: undefined, costs: undefined });
  typeImei(IMEI);
  typeImei("");
  answer({ origem: "consulta", aviso: null, data: { imei2: IMEI2 } });
  await Promise.resolve();
  expect(screen.getByLabelText("IMEI 2")).toHaveValue("");
});

it("falha na busca avisa e deixa cadastrar à mão; edição não consulta", async () => {
  state.lookup.mockRejectedValue(new Error("x"));
  show({ device: undefined, costs: undefined });
  typeImei(IMEI);
  expect(await screen.findByText(/Não foi possível buscar/)).toBeInTheDocument();
});

it("ao editar um aparelho existente não consulta", () => {
  show();
  fireEvent.click(screen.getByRole("button", { name: /Identificação/ }));
  typeImei(IMEI);
  expect(state.lookup).not.toHaveBeenCalled();
});
