import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";

type Row = {
  id: string;
  store_id: string;
  type: string;
  name: string;
  body: string;
  version: number;
  active: boolean;
};
const state = vi.hoisted(() => ({
  rows: [] as Row[],
  writes: [] as string[],
  document: "00000000000191",
  allowed: true,
  tab: { location: { href: "" }, close: () => {}, opener: null },
}));

// No Node o jsPDF grava o arquivo no disco ao "baixar"; o teste não deve deixar PDF na pasta.
vi.mock("jspdf", async (load) => {
  const real = await load<typeof import("jspdf")>();
  class NoDisk extends real.jsPDF {
    constructor(...args: ConstructorParameters<typeof real.jsPDF>) {
      super(...args);
      this.save = (() => this) as unknown as import("jspdf").jsPDF["save"];
    }
  }
  return { ...real, jsPDF: NoDisk, default: NoDisk };
});
vi.mock("@/lib/store-context", () => {
  const store = () => ({
    id: "loja-b",
    name: "Loja B",
    legal_name: null,
    document: state.document,
    phone: null,
    email: null,
    address: null,
    logo_path: null,
  });
  let cache = store();
  return {
    useStore: () => {
      if (cache.document !== state.document) cache = store();
      return { store: cache, perms: { viewContracts: state.allowed } };
    },
  };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      const filters: Array<[string, unknown]> = [];
      let change: Partial<Row> | null = null,
        insert: Partial<Row> | null = null;
      const exec = () => {
        if (table !== "contract_templates") return [];
        if (insert) {
          const row = {
            id: `t${state.rows.length + 1}`,
            version: 1,
            active: true,
            ...insert,
          } as Row;
          state.rows.push(row);
          return [row];
        }
        const hit = state.rows.filter((r) => filters.every(([k, v]) => r[k as keyof Row] === v));
        if (change) hit.forEach((r) => Object.assign(r, change));
        return hit.map((r) => ({ ...r }));
      };
      const q = {
        select: () => q,
        order: () => q,
        in: () => q,
        eq: (k: string, v: unknown) => {
          filters.push([k, v]);
          return q;
        },
        update: (v: Partial<Row>) => {
          state.writes.push(`${table}:update`);
          change = v;
          return q;
        },
        insert: (v: Partial<Row>) => {
          state.writes.push(`${table}:insert`);
          insert = v;
          return q;
        },
        maybeSingle: async () => ({ data: exec()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) =>
          Promise.resolve({ data: exec(), error: null }).then(ok),
      };
      return q;
    },
  },
}));
import { CreateReceipt, StoreReceipt } from "./CustomReceipt";
import { CustomerReceipt } from "./CustomerReceipt";

const sale = {
  id: "h1",
  source_sale_id: "10437335",
  sold_on: "2026-12-26",
  seller_name: null,
  client_name: "Ana Souza",
  client_id: null,
  discount: 0,
  payment_method: null,
  historical_sale_items: [
    {
      position: 1,
      kind: "aparelho",
      description: "IPHONE 13",
      imei: "356938035643809",
      condition: "SEMINOVO",
      battery_health: 90,
      product_type: null,
      quantity: 1,
      unit_price: 1900,
    },
  ],
};
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CreateReceipt />
      <StoreReceipt source={{ sale }} />
      <CustomerReceipt source={{ sale }} />
    </QueryClientProvider>,
  );
const row = (o: Partial<Row> = {}): Row => ({
  id: "t1",
  store_id: "loja-b",
  type: "recibo_personalizado",
  name: "Garantia 90 dias",
  body: "# RECIBO\nCliente: {{cliente.nome}}\nCPF: {{cliente.documento}}\nTotal: {{venda.total}}",
  version: 1,
  active: true,
  ...o,
});

beforeEach(() => {
  state.rows = [];
  state.writes = [];
  state.document = "00000000000191";
  state.allowed = true;
  state.tab.location.href = "";
  vi.spyOn(window, "open").mockImplementation(() => state.tab as unknown as Window);
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => {};
});

it("cria, edita e exclui um recibo da loja", async () => {
  show();
  fireEvent.click((await screen.findAllByText("Criar recibo"))[0]!);
  fireEvent.click(await screen.findByText("Começar com um exemplo"));
  fireEvent.change(screen.getByLabelText("Nome do recibo"), { target: { value: "Meu recibo" } });
  fireEvent.change(screen.getByLabelText("Texto do recibo"), {
    target: { value: "Olá {{cliente.nome}}" },
  });
  expect(
    within(screen.getByTestId("receipt-preview")).getByText("Olá Maria Exemplo"),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByText("Salvar recibo"));
  await waitFor(() =>
    expect(state.rows).toMatchObject([
      { store_id: "loja-b", type: "recibo_personalizado", name: "Meu recibo", version: 1 },
    ]),
  );
  await waitFor(() => expect(screen.getByText("Excluir")).toBeEnabled());
  fireEvent.change(screen.getByLabelText("Texto do recibo"), { target: { value: "Novo texto" } });
  fireEvent.click(screen.getByText("Salvar recibo"));
  await waitFor(() => expect(state.rows[0]).toMatchObject({ body: "Novo texto", version: 2 }));
  await waitFor(() => expect(screen.getByText("Excluir")).toBeEnabled());
  fireEvent.click(screen.getByText("Excluir"));
  fireEvent.click(within(screen.getByRole("alertdialog")).getByText("Excluir"));
  await waitFor(() => expect(state.rows[0]!.active).toBe(false));
});
it("não sobrescreve a alteração feita em outro lugar", async () => {
  state.rows = [row()];
  show();
  fireEvent.click(await screen.findByText("Criar recibo"));
  fireEvent.change(await screen.findByLabelText("Recibo"), { target: { value: "t1" } });
  state.rows[0]!.version = 5;
  fireEvent.change(screen.getByLabelText("Texto do recibo"), { target: { value: "x" } });
  fireEvent.click(screen.getByText("Salvar recibo"));
  await waitFor(() => expect(screen.getByText("Salvar recibo")).toBeEnabled());
  expect(state.rows[0]!.body).toContain("# RECIBO");
});
it("preenche com a venda e abre a conversa do cliente", async () => {
  state.rows = [row()];
  show();
  fireEvent.click(await screen.findByText("Recibo da loja"));
  const text = (await screen.findByLabelText("Texto do recibo")) as HTMLTextAreaElement;
  expect(text.value).toContain("Cliente: Ana Souza");
  expect(text.value).toContain("Total: R$ 1.900,00");
  expect(screen.getByText(/Sem dados nesta venda: CPF/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("WhatsApp do cliente"), {
    target: { value: "31900000000" },
  });
  fireEvent.click(screen.getByText("Enviar pelo WhatsApp"));
  await waitFor(() =>
    expect(state.tab.location.href).toContain("https://wa.me/5531900000000?text="),
  );
  expect(decodeURIComponent(state.tab.location.href)).toContain("Loja B");
});
it("o recibo da DeLucca só aparece para o CNPJ dela", async () => {
  const other = show();
  await screen.findAllByText("Criar recibo");
  expect(screen.queryByText("Recibo do cliente")).toBeNull();
  other.unmount();
  state.document = "58.942.726/0001-23";
  show();
  expect(await screen.findByText("Recibo do cliente")).toBeInTheDocument();
});
it("sem permissão não mostra nada", () => {
  state.allowed = false;
  const { container } = show();
  expect(container).toBeEmptyDOMElement();
});
it("na DeLucca, Criar recibo abre o recibo do cliente em branco e não grava nada", async () => {
  state.document = "58.942.726/0001-23";
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CreateReceipt />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByText("Criar recibo"));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).queryByLabelText("Texto do recibo")).toBeNull();
  expect((within(dialog).getByLabelText("Data") as HTMLInputElement).value).toMatch(
    /^\d{4}-\d{2}-\d{2}$/,
  );
  expect((within(dialog).getByLabelText("Nome") as HTMLInputElement).value).toBe("");
  expect(within(dialog).getByText("Nenhum produto adicionado.")).toBeInTheDocument();
  expect(within(dialog).getByText(/Automático: sem termo/)).toBeInTheDocument();

  fireEvent.click(within(dialog).getByRole("button", { name: "Aparelho" }));
  fireEvent.change(within(dialog).getByLabelText("Nome do produto"), {
    target: { value: "IPHONE 15" },
  });
  fireEvent.change(within(dialog).getByLabelText("Valor unitário (R$)"), {
    target: { value: "3.500,00" },
  });
  fireEvent.change(within(dialog).getByLabelText("Condição"), { target: { value: "NOVO" } });
  expect(within(dialog).getByText(/Automático: Lacrado: 12 meses/)).toBeInTheDocument();
  fireEvent.click(within(dialog).getByText(/O cliente entregou um aparelho/));
  expect(
    within(dialog).getByText(/Automático: Lacrado \+ aparelho de entrada/),
  ).toBeInTheDocument();

  fireEvent.click(within(dialog).getByRole("button", { name: "Acessório" }));
  expect(within(dialog).getAllByLabelText("Nome do produto")).toHaveLength(2);
  fireEvent.click(within(dialog).getAllByLabelText("Remover produto")[1]!);
  expect(within(dialog).getAllByLabelText("Nome do produto")).toHaveLength(1);
  expect(within(dialog).getByText("Venda R$ 3.500,00")).toBeInTheDocument();
  fireEvent.change(within(dialog).getByLabelText("Data"), { target: { value: "2026-01-15" } });
  expect((within(dialog).getByLabelText("Data") as HTMLInputElement).value).toBe("2026-01-15");
  expect(state.writes).toEqual([]);
});
