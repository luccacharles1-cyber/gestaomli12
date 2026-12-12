import { describe, expect, it } from "vitest";
import {
  clientIpFrom, fillTokens, parseInline, parseLegalMarkdown, publishProblems, readSignupDeclaration, signupCovers, toCsv,
  type PendingItem,
} from "./legal";

const company = { razao_social: "Empresa Teste Ltda", cnpj: "11.222.333/0001-81", nome_comercial: "  " };

describe("fillTokens / publishProblems", () => {
  it("troca marcadores preenchidos e mantém os vazios", () => {
    const r = fillTokens("A {{razao_social}} ({{cnpj}}) — {{nome_comercial}} em {{data_vigencia}}", company, new Date("2026-12-12T15:00:00Z"));
    expect(r).toBe("A Empresa Teste Ltda (11.222.333/0001-81) — {{nome_comercial}} em 12/12/2026");
  });

  it("aponta [PENDENTE], dados da empresa faltando e marcadores desconhecidos", () => {
    const p = publishProblems("[PENDENTE: x] texto [pendente: y] {{razao_social}} {{foro}} {{foro}} {{xyz}}", company);
    expect(p).toEqual([
      "O texto ainda tem 2 trecho(s) marcado(s) como [PENDENTE].",
      'Preencha "foro (comarca)" nos dados da empresa.',
      "Marcador desconhecido no texto: {{xyz}}.",
    ]);
  });

  it("texto revisado e dados completos: nada a apontar", () => {
    expect(publishProblems("Contrato com {{razao_social}}, vigência {{data_vigencia}}.", company)).toEqual([]);
  });
});

describe("parseLegalMarkdown", () => {
  it("títulos, parágrafos, listas e negrito", () => {
    const b = parseLegalMarkdown("# Título\n\n## 1. Seção\nLinha um\nlinha dois\n\n- item **forte**\n- outro\n  continuação\n\n1. primeiro\n2. segundo");
    expect(b.map((x) => x.type)).toEqual(["h1", "h2", "p", "ul", "ol"]);
    expect(b[2]).toEqual({ type: "p", content: [{ text: "Linha um linha dois", bold: false, pending: false }] });
    const ul = b[3] as { type: "ul"; items: { text: string; bold: boolean }[][] };
    expect(ul.items[0]).toEqual([{ text: "item ", bold: false, pending: false }, { text: "forte", bold: true, pending: false }]);
    expect(ul.items[1]![0]!.text).toBe("outro continuação");
  });

  it("HTML fica como texto (sem interpretação)", () => {
    const b = parseLegalMarkdown("<script>alert(1)</script> <img src=x onerror=y>");
    expect(b).toEqual([{ type: "p", content: [{ text: "<script>alert(1)</script> <img src=x onerror=y>", bold: false, pending: false }] }]);
  });

  it("destaca trechos pendentes", () => {
    expect(parseInline("Prazo: [PENDENTE: definir SLA] dias")).toEqual([
      { text: "Prazo: ", bold: false, pending: false },
      { text: "[PENDENTE: definir SLA]", bold: false, pending: true },
      { text: " dias", bold: false, pending: false },
    ]);
  });
});

const pend = (version_id: string, store_id: string | null = null): PendingItem => ({
  document_id: "d", slug: "s", title: "t", kind: "aceite", audience: store_id ? "proprietarios" : "todos",
  version_id, version_number: 1, store_id, store_name: null,
});

describe("aceite no cadastro", () => {
  it("só cobre quando todas as pendências de conta foram marcadas", () => {
    expect(signupCovers([pend("a"), pend("b")], ["a", "b"])).toBe(true);
    expect(signupCovers([pend("a"), pend("b")], ["a"])).toBe(false);
    expect(signupCovers([pend("a"), pend("c", "loja")], ["a", "c"])).toBe(false);
    expect(signupCovers([], ["a"])).toBe(false);
  });

  it("lê a declaração do cadastro com segurança", () => {
    const id = "5ec2baeb-3c73-460f-be59-36c3a45e71f4";
    expect(readSignupDeclaration({ legal_signup: { versions: [id, "x", 3], consents: [], declared_at: "2026-12-12T10:00:00Z" } }))
      .toEqual({ versions: [id], consents: [], declared_at: "2026-12-12T10:00:00Z", done: false });
    expect(readSignupDeclaration({ legal_signup: { versions: [id] } })).toBeNull();
    expect(readSignupDeclaration(null)).toBeNull();
  });
});

describe("servidor e exportação", () => {
  it("IP do cliente: Netlify primeiro, depois X-Forwarded-For; valores estranhos são ignorados", () => {
    const h = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null });
    expect(clientIpFrom(h({ "x-nf-client-connection-ip": "200.1.2.3", "x-forwarded-for": "9.9.9.9" }))).toBe("200.1.2.3");
    expect(clientIpFrom(h({ "x-forwarded-for": "2804:14c::1, 10.0.0.1" }))).toBe("2804:14c::1");
    expect(clientIpFrom(h({ "x-forwarded-for": "<script>" }))).toBeNull();
    expect(clientIpFrom(h({}))).toBeNull();
  });

  it("CSV com ponto e vírgula, aspas e proteção contra fórmula", () => {
    const csv = toCsv(["a", "b"], [["x;y", '=SOMA(1)'], [null, 'diz "oi"']]);
    expect(csv).toBe('﻿a;b\r\n"x;y";\'=SOMA(1)\r\n;"diz ""oi"""\r\n');
  });
});
