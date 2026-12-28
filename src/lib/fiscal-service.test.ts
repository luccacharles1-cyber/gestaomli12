// SIMULAÇÃO PARA TESTES: o "provedor" e o "banco" abaixo existem só aqui. O banco em memória segue as regras da
// migração 0067 (uma nota ativa por venda, idempotência por token, status que não regride, evento repetido ignorado).
import { describe, expect, it } from "vitest";
import {
  ACTIVE_FISCAL_STATUSES,
  fiscalCanMove,
  type FiscalStatus,
  type NfceSnapshot,
  type DeliveryStatus,
} from "./fiscal";
import {
  FiscalProviderError,
  type FiscalProvider,
  type ProviderOutcome,
} from "./fiscal-provider.server";
import {
  applyWebhookEvent,
  cancelDocument,
  emitDocument,
  refreshDocument,
  type FiscalCtx,
  type FiscalDoc,
  type FiscalRepo,
} from "./fiscal-service.server";
import { deliverDocument, type DeliveryRepo } from "./fiscal-delivery.server";

const snapshot = { model: 65, items: [], totals: { total: "100.00" } } as unknown as NfceSnapshot;

class MemoryRepo implements FiscalRepo {
  docs = new Map<string, FiscalDoc & Record<string, unknown>>();
  events: Array<{ doc: string; kind: string; key: string | null; applied: boolean }> = [];
  files: string[] = [];
  /** Igual a fiscal_document_start: token repetido ou nota ativa na venda devolvem a mesma nota. */
  start(storeId: string, saleId: string, token: string): { created: boolean; doc: FiscalDoc } {
    for (const d of this.docs.values())
      if (d.store_id === storeId && d["client_token"] === token) return { created: false, doc: d };
    for (const d of this.docs.values())
      if (d.sale_id === saleId && ACTIVE_FISCAL_STATUSES.includes(d.status))
        return { created: false, doc: d };
    const doc = {
      id: `doc${this.docs.size + 1}`,
      store_id: storeId,
      sale_id: saleId,
      status: "em_validacao" as FiscalStatus,
      environment: "homologacao" as const,
      provider: "simulado",
      snapshot,
      attempts: 0,
      next_check_at: null,
      last_checked_at: null,
      authorized_at: null,
      cancel_status: null,
      xml_path: null,
      danfe_path: null,
      client_token: token,
    };
    this.docs.set(doc.id, doc);
    return { created: true, doc };
  }
  async apply(
    id: string,
    status: FiscalStatus | null,
    fields: Record<string, unknown>,
    kind: string,
    key: string | null,
  ) {
    const d = this.docs.get(id)!;
    if (key && this.events.some((e) => e.doc === id && e.key === key)) return "duplicado" as const;
    let ok = status == null || fiscalCanMove(d.status, status);
    if (
      fields["cancel_status"] &&
      (d.cancel_status === "concluido" || !["autorizada", "cancelada"].includes(status ?? d.status))
    )
      ok = false;
    if (ok) {
      if (status) d.status = status;
      for (const [k, v] of Object.entries(fields))
        if (v !== undefined && !(k === "authorized_at" && d.authorized_at))
          (d as Record<string, unknown>)[k] = v;
      if (status === "cancelada") d.cancel_status = "concluido";
    }
    this.events.push({ doc: id, kind, key, applied: ok });
    return ok ? ("aplicado" as const) : ("ignorado" as const);
  }
  async get(id: string) {
    return { ...this.docs.get(id)! };
  }
  async saveFile(doc: FiscalDoc, kind: "xml" | "danfe") {
    const p = `${doc.store_id}/${doc.id}/${kind}`;
    this.files.push(p);
    return p;
  }
}

type Script = Partial<
  Record<"emit" | "consult" | "cancel", Array<ProviderOutcome | FiscalProviderError>>
>;
function simulatedProvider(script: Script) {
  const calls = { emit: 0, consult: 0, cancel: 0, file: 0 };
  const next = (k: keyof Script) => {
    calls[k]++;
    const r = script[k]?.shift();
    if (!r) throw new Error(`simulação sem resposta para ${k}`);
    if (r instanceof FiscalProviderError) throw r;
    return r;
  };
  const p: FiscalProvider = {
    id: "simulado",
    label: "Provedor simulado (teste)",
    needs: { token: true, certificate: false, csc: false },
    emit: async () => next("emit"),
    consult: async () => next("consult"),
    cancel: async () => next("cancel"),
    file: async () => {
      calls.file++;
      return { bytes: new Uint8Array([1]), mime: "application/xml" };
    },
  };
  return { p, calls };
}
const authorized: ProviderOutcome = {
  state: "autorizada",
  code: "100",
  message: "Autorizado o uso da NF-e",
  chave: "3".repeat(44),
  numero: 7,
  serie: 1,
  protocolo: "135",
  authorizedAt: "2026-12-28T12:00:00Z",
};
const timeout = () => new FiscalProviderError("tempo esgotado", true);
const ctxFor = (repo: MemoryRepo, p: FiscalProvider, t = "2026-12-28T12:00:00Z"): FiscalCtx => ({
  repo,
  provider: p,
  cred: { environment: "homologacao", token: "t", certificate: null, csc: null },
  now: () => new Date(t),
});

describe("NFC-e: emissão (provedor SIMULADO)", () => {
  it("emissão em homologação autorizada guarda chave, protocolo e arquivos oficiais", async () => {
    const repo = new MemoryRepo();
    const { p, calls } = simulatedProvider({ emit: [authorized] });
    const { doc } = repo.start("loja1", "venda1", "tok1");
    const d = await emitDocument(ctxFor(repo, p), doc);
    expect(d.status).toBe("autorizada");
    expect(d).toMatchObject({
      chave: "3".repeat(44),
      protocolo: "135",
      status_code: "100",
      xml_path: "loja1/doc1/xml",
      danfe_path: "loja1/doc1/danfe",
    });
    expect(calls).toMatchObject({ emit: 1, consult: 0, file: 2 });
  });
  it("rejeição por dados inválidos guarda o código oficial e não repete sozinha", async () => {
    const repo = new MemoryRepo();
    const { p, calls } = simulatedProvider({
      emit: [{ state: "rejeitada", code: "778", message: "Rejeição: Informado NCM inexistente" }],
    });
    const { doc } = repo.start("loja1", "venda1", "tok1");
    const d = await emitDocument(ctxFor(repo, p), doc);
    expect(d).toMatchObject({ status: "rejeitada", status_code: "778" });
    const again = await emitDocument(ctxFor(repo, p), d); // clicar de novo numa rejeitada não reenvia
    expect(again.status).toBe("rejeitada");
    expect(calls.emit).toBe(1);
    expect(repo.start("loja1", "venda1", "tok2").created).toBe(true); // corrigido o cadastro, nova tentativa é outra nota
  });
  it("recusa definitiva do provedor (antes da Sefaz) vira rejeição sem nova tentativa", async () => {
    const repo = new MemoryRepo();
    const { p } = simulatedProvider({
      emit: [new FiscalProviderError("CNPJ do emitente não habilitado", false, true, "422")],
    });
    const d = await emitDocument(ctxFor(repo, p), repo.start("loja1", "venda1", "tok1").doc);
    expect(d).toMatchObject({ status: "rejeitada", status_code: "422" });
  });
  it("clique duplo e requisições concorrentes devolvem a mesma nota", async () => {
    const repo = new MemoryRepo();
    const a = repo.start("loja1", "venda1", "tokA");
    const b = repo.start("loja1", "venda1", "tokB"); // outra aba, outro token: nota ativa na venda
    const c = repo.start("loja1", "venda1", "tokA"); // mesmo clique repetido
    expect([a.created, b.created, c.created]).toEqual([true, false, false]);
    expect(new Set([a.doc.id, b.doc.id, c.doc.id]).size).toBe(1);
  });
  it("timeout não é rejeição: consulta antes de repetir e reconcilia a autorização posterior", async () => {
    const repo = new MemoryRepo();
    const { p, calls } = simulatedProvider({ emit: [timeout()], consult: [authorized] });
    const first = await emitDocument(ctxFor(repo, p), repo.start("loja1", "venda1", "tok1").doc);
    expect(first.status).toBe("aguardando_consulta");
    expect(first.next_check_at).toBe("2026-12-28T12:00:10.000Z");
    const second = await emitDocument(ctxFor(repo, p), first); // usuário clica de novo
    expect(second.status).toBe("autorizada");
    expect(calls).toMatchObject({ emit: 1, consult: 1 }); // não emitiu duas vezes
  });
  it("timeout sem recebimento pelo provedor: reenvia com a MESMA referência", async () => {
    const repo = new MemoryRepo();
    const refs: string[] = [];
    const { p } = simulatedProvider({
      emit: [timeout(), authorized],
      consult: [{ state: "nao_encontrada" }],
    });
    const emit = p.emit;
    p.emit = (c, ref, s) => (refs.push(ref), emit(c, ref, s));
    const first = await emitDocument(ctxFor(repo, p), repo.start("loja1", "venda1", "tok1").doc);
    const second = await emitDocument(ctxFor(repo, p), first);
    expect(second.status).toBe("autorizada");
    expect(refs).toEqual(["doc1", "doc1"]);
  });
  it("consulta respeita a espera progressiva; pedido manual tem piso de 10 s", async () => {
    const repo = new MemoryRepo();
    const { p, calls } = simulatedProvider({
      emit: [{ state: "processando" }],
      consult: [authorized],
    });
    const d = await emitDocument(ctxFor(repo, p), repo.start("loja1", "venda1", "tok1").doc);
    expect(d.status).toBe("processando");
    expect((await refreshDocument(ctxFor(repo, p, "2026-12-28T12:00:03Z"), d, false)).status).toBe(
      "processando",
    );
    expect((await refreshDocument(ctxFor(repo, p, "2026-12-28T12:00:05Z"), d, true)).status).toBe(
      "processando",
    );
    expect(calls.consult).toBe(0);
    expect((await refreshDocument(ctxFor(repo, p, "2026-12-28T12:00:11Z"), d, false)).status).toBe(
      "autorizada",
    );
  });
});

describe("NFC-e: webhooks e cancelamento (provedor SIMULADO)", () => {
  it("webhook repetido é ignorado e fora de ordem não regride o status", async () => {
    const repo = new MemoryRepo();
    const { p } = simulatedProvider({ emit: [{ state: "processando" }] });
    const d = await emitDocument(ctxFor(repo, p), repo.start("loja1", "venda1", "tok1").doc);
    const ctx = ctxFor(repo, p);
    expect(await applyWebhookEvent(ctx, d, authorized, "evt-2")).toBe("aplicado");
    expect(await applyWebhookEvent(ctx, d, authorized, "evt-2")).toBe("duplicado");
    expect(await applyWebhookEvent(ctx, d, { state: "processando" }, "evt-1")).toBe("ignorado"); // chegou atrasado
    expect((await repo.get(d.id)).status).toBe("autorizada");
  });
  it("cancelamento autorizado e cancelamento rejeitado (nota segue autorizada)", async () => {
    const repo = new MemoryRepo();
    const { p } = simulatedProvider({
      emit: [authorized, authorized],
      cancel: [
        {
          state: "autorizada",
          cancel: {
            state: "rejeitado",
            code: "501",
            message: "Rejeição: prazo de cancelamento superior ao previsto",
          },
        },
        { state: "cancelada", cancel: { state: "concluido", code: "135", protocolo: "999" } },
      ],
    });
    const d1 = await emitDocument(ctxFor(repo, p), repo.start("loja1", "venda1", "tok1").doc);
    const rejected = await cancelDocument(ctxFor(repo, p), d1, "Erro de digitação na venda");
    expect(rejected).toMatchObject({
      status: "autorizada",
      cancel_status: "rejeitado",
      cancel_code: "501",
    });
    const ok = await cancelDocument(ctxFor(repo, p), rejected, "Erro de digitação na venda");
    expect(ok).toMatchObject({
      status: "cancelada",
      cancel_status: "concluido",
      cancel_protocol: "999",
    });
    expect(await applyWebhookEvent(ctxFor(repo, p), ok, authorized, "evt-tardio")).toBe("ignorado");
  });
});

describe("NFC-e: envio ao cliente", () => {
  class MemoryDeliveries implements DeliveryRepo {
    rows = new Map<
      string,
      { id: string; status: DeliveryStatus; token: string; error: string | null }
    >();
    async start(a: { token: string }) {
      const found = [...this.rows.values()].find((r) => r.token === a.token);
      if (found) return { created: false, delivery: found };
      const row = {
        id: `env${this.rows.size + 1}`,
        status: "pendente" as DeliveryStatus,
        token: a.token,
        error: null,
      };
      this.rows.set(row.id, row);
      return { created: true, delivery: row };
    }
    async apply(
      id: string,
      status: DeliveryStatus,
      _m: string | null,
      _p: string | null,
      error: string | null,
    ) {
      const r = this.rows.get(id)!;
      r.status = status;
      r.error = error;
      return "aplicado";
    }
  }
  const doc = {
    id: "doc1",
    store_id: "loja1",
    status: "autorizada",
    environment: "producao" as const,
    total: "3000.00",
    sale_number: 42,
  };
  const base = {
    doc,
    channel: "whatsapp" as const,
    recipient: "(11) 99999-0000",
    clientName: "Maria",
    storeName: "Loja",
    homologRecipients: [],
    template: null,
    actor: "u1",
    automatic: false,
  };

  it("falha no WhatsApp não reemite a nota; reenvio cria outro envio do mesmo documento", async () => {
    const repo = new MemoryDeliveries();
    const deps = {
      repo,
      email: null,
      makeLink: async () => "https://app/nf/x",
      whatsapp: async () => {
        throw new Error("Fora da janela de 24 horas");
      },
    };
    const r1 = await deliverDocument(deps, { ...base, token: "e1" });
    expect(r1.status).toBe("falhou");
    const ok = { ...deps, whatsapp: async () => ({ messageId: "m1", status: "sent" }) };
    const r2 = await deliverDocument(ok, { ...base, token: "e2" });
    expect(r2).toMatchObject({ status: "aceito", created: true });
    const again = await deliverDocument(ok, { ...base, token: "e2" }); // clique repetido no mesmo envio
    expect(again.created).toBe(false);
    expect(repo.rows.size).toBe(2);
    // O envio não recebe nenhuma função de emissão (deps = repo, whatsapp, email, link): não há como reemitir.
    expect(Object.keys(deps).sort()).toEqual(["email", "makeLink", "repo", "whatsapp"]);
  });
  it("sem serviço de e-mail o envio é recusado (nunca simulado como enviado)", async () => {
    const repo = new MemoryDeliveries();
    await expect(
      deliverDocument(
        {
          repo,
          email: null,
          makeLink: async () => "L",
          whatsapp: async () => ({ messageId: "m", status: "sent" }),
        },
        { ...base, channel: "email", recipient: "m@ex.com", token: "e1" },
      ),
    ).rejects.toThrow(/e-mail/);
    expect(repo.rows.size).toBe(0);
  });
  it("homologação: só para destinatários de teste e nunca automático", async () => {
    const repo = new MemoryDeliveries();
    const deps = {
      repo,
      email: null,
      makeLink: async () => "L",
      whatsapp: async () => ({ messageId: "m", status: "sent" }),
    };
    const h = { ...base, doc: { ...doc, environment: "homologacao" as const } };
    await expect(deliverDocument(deps, { ...h, token: "e1" })).rejects.toThrow(
      /destinatários de teste/,
    );
    await expect(
      deliverDocument(deps, {
        ...h,
        homologRecipients: ["11 9 9999-0000"],
        automatic: true,
        token: "e2",
      }),
    ).rejects.toThrow(/automático/);
    expect(
      (await deliverDocument(deps, { ...h, homologRecipients: ["5511999990000"], token: "e3" }))
        .status,
    ).toBe("aceito");
  });
  it("nota não autorizada não é enviada", async () => {
    const repo = new MemoryDeliveries();
    const deps = {
      repo,
      email: null,
      makeLink: async () => "L",
      whatsapp: async () => ({ messageId: "m", status: "sent" }),
    };
    await expect(
      deliverDocument(deps, { ...base, doc: { ...doc, status: "rejeitada" }, token: "e1" }),
    ).rejects.toThrow(/autorizadas/);
  });
});
