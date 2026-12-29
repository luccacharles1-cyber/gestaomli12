/* eslint-disable @typescript-eslint/no-explicit-any */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  support: { ok: true } as any,
  permission: "default" as string,
  sub: null as null | { endpoint: string },
  status: { state: "nao_cadastrado" } as any,
  subscribeResult: {
    ok: true,
    sub: { endpoint: "https://fcm.googleapis.com/x", p256dh: "p", auth: "a", label: "" },
  } as any,
  serverSubscribe: vi.fn(async () => ({ ok: true })),
  saveSub: vi.fn(),
  prefs: { scope: "proprias", hide_amount: false, can_all: false },
  savePrefs: vi.fn(),
  configured: true,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/push-client", () => ({
  currentSupport: () => s.support,
  permissionState: async () => s.permission,
  nativeRegister: vi.fn(),
  existingSubscription: async () => s.sub,
  subscribeThisDevice: vi.fn(async () => s.subscribeResult),
  forgetThisDevice: vi.fn(),
  markSessionUser: vi.fn(),
  rememberDeviceOwner: vi.fn(),
}));
// No navegador (não no app): os testes cobrem o fluxo Web Push.
vi.mock("@/lib/native-app", () => ({ isNativeApp: () => false, nativePlatform: () => "web" }));
vi.mock("@/lib/sale-push.functions", () => ({
  pushConfig: "config",
  pushSubscribe: "subscribe",
  pushUnsubscribe: "unsubscribe",
  pushDeviceStatus: "status",
  pushSendTest: "test",
  pushRegisterNative: "native",
  salePushPrefs: "prefs",
  saveSalePushPrefs: "savePrefs",
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: string) =>
    ({
      config: async () => ({ configured: s.configured, publicKey: s.configured ? "BKEY" : null, ios: false, android: false }),
      native: vi.fn(),
      subscribe: s.serverSubscribe,
      unsubscribe: async () => ({ removed: true }),
      status: async () => s.status,
      test: async () => ({ outcome: "aceita" }),
      prefs: async () => s.prefs,
      savePrefs: s.savePrefs,
    })[fn],
}));

import { SalePushSettings } from "./SalePushSettings";

function renderIt() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <SalePushSettings storeId="loja-a" userId="u1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  s.support = { ok: true };
  s.permission = "default";
  s.sub = null;
  s.status = { state: "nao_cadastrado" };
  s.configured = true;
  s.serverSubscribe.mockReset().mockResolvedValue({ ok: true });
  s.prefs = { scope: "proprias", hide_amount: false, can_all: false };
});

it("iPhone fora da Tela de Início: mostra como instalar e não oferece ativar", async () => {
  s.support = { ok: false, reason: "ios_instalar" };
  renderIt();
  expect(await screen.findByText(/instale o Gestão na Tela de Início/)).toBeTruthy();
  expect(screen.getByText(/Adicionar à Tela de Início/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Ativar neste celular" })).toBeNull();
});

it("só mostra ativo depois que o servidor confirma o cadastro", async () => {
  renderIt();
  const btn = await screen.findByRole("button", { name: "Ativar neste celular" });
  expect(screen.getByText("Desativado neste aparelho")).toBeTruthy();
  s.serverSubscribe.mockRejectedValueOnce(new Error("falhou"));
  fireEvent.click(btn);
  await waitFor(() => expect(s.serverSubscribe).toHaveBeenCalled());
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Ativar neste celular" })).toBeTruthy(),
  );
  expect(screen.queryByText("Ativo neste aparelho")).toBeNull();
});

it("com cadastro confirmado, mostra ativo, teste e desativar", async () => {
  s.permission = "granted";
  s.sub = { endpoint: "https://fcm.googleapis.com/x" };
  s.status = { state: "ativo", lastAcceptedAt: null };
  renderIt();
  expect(await screen.findByText("Ativo neste aparelho")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Enviar notificação de teste" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Desativar neste celular" })).toBeTruthy();
});

it("aparelho inscrito por outra conta não aparece como ativo", async () => {
  s.permission = "granted";
  s.sub = { endpoint: "https://fcm.googleapis.com/x" };
  s.status = { state: "outra_conta" };
  renderIt();
  expect(await screen.findByRole("button", { name: "Ativar neste celular" })).toBeTruthy();
  expect(screen.queryByText("Ativo neste aparelho")).toBeNull();
});

it("permissão negada explica como liberar", async () => {
  s.permission = "denied";
  renderIt();
  expect(await screen.findByText(/estão bloqueadas neste aparelho/)).toBeTruthy();
});

it("vendedor não vê a opção de todas as vendas", async () => {
  renderIt();
  expect(await screen.findByText("Só as minhas vendas")).toBeTruthy();
  expect(screen.queryByText("Todas as vendas da loja")).toBeNull();
  expect(screen.getByText(/recebe só as próprias vendas/)).toBeTruthy();
});

it("servidor sem chaves: avisa e não deixa ativar", async () => {
  s.configured = false;
  renderIt();
  expect(await screen.findByText(/ainda não foi configurado no servidor/)).toBeTruthy();
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "Ativar neste celular" }) as HTMLButtonElement).disabled,
    ).toBe(true),
  );
});
