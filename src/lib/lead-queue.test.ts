import { describe, expect, it } from "vitest";
import { matchesSearch, queueItems, type PendingRow } from "./lead-queue";

const now = new Date("2026-12-05T15:00:00Z");
const row = (p: Partial<PendingRow>): PendingRow => ({ conv_id: "c", client_name: null, phone: "551198765432", waiting_since: "2026-12-05T14:50:00Z", last_inbound_preview: "Oi", last_inbound_at: null, ...p });

describe("Filtro Sem resposta", () => {
  it("mostra o nome do cliente, a prévia da última recebida e a espera", () => {
    const [i] = queueItems([row({ client_name: "Carla Dias", waiting_since: "2026-12-05T14:40:00Z", last_inbound_preview: "Aceitam cartão?" })], now);
    expect(i).toMatchObject({ name: "Carla Dias", preview: "Aceitam cartão?", wait: "20 min" });
  });
  it("sem nome: número do WhatsApp formatado", () => {
    expect(queueItems([row({ client_name: null })], now)[0]!.name).toBe("+55 (11) 99876-5432");
  });
  it("mensagem que acabou de chegar aparece com 0 min", () => {
    expect(queueItems([row({ waiting_since: "2026-12-05T14:59:50Z" })], now)[0]!.wait).toBe("0 min");
  });
  it("ordena da espera mais longa para a mais curta", () => {
    const items = queueItems([row({ conv_id: "b", waiting_since: "2026-12-05T14:55:00Z" }), row({ conv_id: "a", waiting_since: "2026-12-03T15:00:00Z" }), row({ conv_id: "c", waiting_since: "2026-12-05T14:30:00Z" })], now);
    expect(items.map((i) => i.id)).toEqual(["a", "c", "b"]);
    expect(items[0]!.wait).toBe("48 h");
  });
  it("busca por nome ou número, como na lista de todas", () => {
    const i = { name: "Carla Dias", phone: "5511987654321" };
    expect(matchesSearch(i, "carla")).toBe(true);
    expect(matchesSearch(i, "98765")).toBe(true);
    expect(matchesSearch(i, "bruno")).toBe(false);
    expect(matchesSearch(i, "")).toBe(true);
  });
});
