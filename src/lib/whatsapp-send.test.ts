/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ATTENTION_MESSAGE } from "./whatsapp-health";

const s = vi.hoisted(() => ({
  status: "desconectado",
  existing: null as null | { id: string; status: string },
  writes: [] as string[],
  rpcs: [] as string[],
  gw: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => {
  const q = (table: string): any => {
    const api: any = {
      select: () => api,
      eq: () => api,
      insert: () => {
        s.writes.push(`${table}:insert`);
        return Promise.resolve({ error: null });
      },
      update: () => {
        s.writes.push(`${table}:update`);
        return api;
      },
      maybeSingle: () =>
        Promise.resolve({
          data:
            table === "whatsapp_connections"
              ? { id: "c1", phone_number_id: "111", details: {}, status: s.status }
              : s.existing,
          error: null,
        }),
    };
    return api;
  };
  return {
    supabaseAdmin: {
      from: q,
      rpc: (n: string) => {
        s.rpcs.push(n);
        return Promise.resolve({ data: "conv1", error: null });
      },
    },
  };
});
vi.mock("./whatsapp-gateway.server", () => ({ gw: s.gw, metaError: () => "x" }));

import { assertCanSend, sendWhatsappToPhone } from "./whatsapp-send.server";

const send = () =>
  sendWhatsappToPhone({
    storeId: "A",
    phone: "5531900000000",
    name: null,
    text: "Sua nota fiscal",
    template: null,
    clientToken: "tok-1",
    userId: null,
  });

beforeEach(() => {
  s.writes = [];
  s.rpcs = [];
  s.existing = null;
  s.gw.mockReset();
});

describe("envios pausados com a conexão com problema", () => {
  it("só 'conectado' envia", () => {
    expect(() => assertCanSend("conectado")).not.toThrow();
    for (const st of [
      "revalidar",
      "desconectado",
      "sem_permissao",
      "token_invalido",
      "restrito",
      "conta_excluida",
      null,
    ])
      expect(() => assertCanSend(st)).toThrow(ATTENTION_MESSAGE);
  });
  it.each(["desconectado", "revalidar", "token_invalido"])(
    "%s: não cria conversa, não grava mensagem e não chama a Meta",
    async (st) => {
      s.status = st;
      await expect(send()).rejects.toThrow(ATTENTION_MESSAGE);
      expect(s.writes).toEqual([]);
      expect(s.rpcs).toEqual([]);
      expect(s.gw).not.toHaveBeenCalled();
    },
  );
  it("repetição de um envio já gravado devolve o mesmo, sem reenviar", async () => {
    s.status = "desconectado";
    s.existing = { id: "m1", status: "delivered" };
    await expect(send()).resolves.toEqual({ messageId: "m1", status: "delivered" });
    expect(s.gw).not.toHaveBeenCalled();
  });
});
