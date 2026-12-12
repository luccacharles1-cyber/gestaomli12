// Central Jurídica e LGPD: regras puras usadas pelas telas e pelas server functions.
// O banco (migração 0051) é quem garante versões imutáveis, aceites completos e isolamento;
// aqui só formatamos, conferimos antes de enviar e explicamos ao usuário.

export type AcceptanceKind = "aceite" | "ciencia" | "nenhum";
export type Audience = "todos" | "proprietarios";
export type AcceptMethod = "cadastro" | "atualizacao" | "central";
export type PrivacyKind = "acesso" | "correcao" | "exportacao" | "exclusao" | "contato";
export type PrivacyStatus = "aberta" | "em_analise" | "concluida" | "recusada";

export type LegalDocument = {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  sort_order: number;
  acceptance_kind: AcceptanceKind;
  audience: Audience;
  current_version_id: string | null;
  reaccept_after: string | null;
};

export type LegalVersion = {
  id: string;
  document_id: string;
  version_number: number;
  status: "rascunho" | "publicado";
  title: string;
  content: string;
  change_summary: string | null;
  requires_reacceptance: boolean;
  content_sha256: string | null;
  review_note: string | null;
  created_at: string;
  updated_at: string;
  published_at: string | null;
};

export type PendingItem = {
  document_id: string;
  slug: string;
  title: string;
  kind: "aceite" | "ciencia";
  audience: Audience;
  version_id: string;
  version_number: number;
  store_id: string | null;
  store_name: string | null;
};

export type CompanySettings = {
  razao_social: string | null;
  nome_comercial: string | null;
  cnpj: string | null;
  endereco: string | null;
  email_juridico: string | null;
  email_privacidade: string | null;
  encarregado_nome: string | null;
  telefone_contato: string | null;
  foro: string | null;
};

export const COMPANY_FIELDS: { key: keyof CompanySettings; label: string; hint?: string }[] = [
  { key: "razao_social", label: "Razão social" },
  { key: "nome_comercial", label: "Nome comercial" },
  { key: "cnpj", label: "CNPJ", hint: "14 dígitos" },
  { key: "endereco", label: "Endereço completo" },
  { key: "email_juridico", label: "E-mail jurídico" },
  { key: "email_privacidade", label: "E-mail de privacidade (LGPD)" },
  { key: "encarregado_nome", label: "Encarregado pelo tratamento de dados (DPO)" },
  { key: "telefone_contato", label: "Telefone de contato" },
  { key: "foro", label: "Foro (comarca/UF)" },
];

export const KIND_LABEL: Record<AcceptanceKind, string> = {
  aceite: "Aceite obrigatório",
  ciencia: "Ciência obrigatória",
  nenhum: "Só consulta",
};

export const AUDIENCE_LABEL: Record<Audience, string> = {
  todos: "Todas as contas",
  proprietarios: "Proprietários (por loja)",
};

export const METHOD_LABEL: Record<AcceptMethod, string> = {
  cadastro: "No cadastro",
  atualizacao: "Atualização dos documentos",
  central: "Central de Privacidade",
};

export const PRIVACY_KIND_LABEL: Record<PrivacyKind, string> = {
  acesso: "Acesso aos meus dados",
  correcao: "Correção de dados",
  exportacao: "Exportação (portabilidade)",
  exclusao: "Exclusão da conta e dos dados",
  contato: "Falar com o encarregado (LGPD)",
};

export const PRIVACY_STATUS_LABEL: Record<PrivacyStatus, string> = {
  aberta: "Aberta",
  em_analise: "Em análise",
  concluida: "Concluída",
  recusada: "Recusada",
};

// ---------------------------------------------------------------- Texto dos documentos

const TOKEN_LABEL: Record<string, string> = {
  razao_social: "razão social",
  nome_comercial: "nome comercial",
  cnpj: "CNPJ",
  endereco: "endereço",
  email_juridico: "e-mail jurídico",
  email_privacidade: "e-mail de privacidade",
  encarregado_nome: "nome do encarregado (DPO)",
  telefone_contato: "telefone de contato",
  foro: "foro (comarca)",
};

/** Mesmo resultado de `legal_render` no banco: troca os marcadores preenchidos e mantém os vazios. */
export function fillTokens(content: string, company: Partial<CompanySettings> | null, today = new Date()): string {
  const values: Record<string, string | null | undefined> = {
    ...(company ?? {}),
    data_vigencia: today.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }),
  };
  return content.replace(/\{\{([a-zA-Z_]+)\}\}/g, (all, key: string) => {
    const v = values[key];
    return typeof v === "string" && v.trim() ? v.trim() : all;
  });
}

/** Espelho de `legal_publish_problems`: o banco recusa a publicação pelos mesmos motivos. */
export function publishProblems(content: string, company: Partial<CompanySettings> | null): string[] {
  const r = fillTokens(content, company);
  const out: string[] = [];
  const pend = (r.toUpperCase().match(/\[PENDENTE/g) ?? []).length;
  if (pend > 0) out.push(`O texto ainda tem ${pend} trecho(s) marcado(s) como [PENDENTE].`);
  const seen = new Set<string>();
  for (const m of r.matchAll(/\{\{([a-zA-Z_]+)\}\}/g)) {
    const k = m[1]!;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(TOKEN_LABEL[k] ? `Preencha "${TOKEN_LABEL[k]}" nos dados da empresa.` : `Marcador desconhecido no texto: {{${k}}}.`);
  }
  return out;
}

export type Inline = { text: string; bold: boolean; pending: boolean };
export type Block =
  | { type: "h1" | "h2" | "h3" | "p"; content: Inline[] }
  | { type: "ul" | "ol"; items: Inline[][] };

/** Negrito (**texto**) e destaque de [PENDENTE: …]. Nada vira HTML: o texto é sempre exibido como texto. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  for (const part of parts) {
    if (!part) continue;
    const bold = part.startsWith("**") && part.endsWith("**") && part.length > 4;
    const body = bold ? part.slice(2, -2) : part;
    for (const seg of body.split(/(\[PENDENTE[^\]]*\])/gi)) {
      if (!seg) continue;
      out.push({ text: seg, bold, pending: /^\[PENDENTE/i.test(seg) });
    }
  }
  return out;
}

/** Subconjunto de Markdown usado nas minutas: títulos #/##/###, parágrafos, listas "- " e "1. ". */
export function parseLegalMarkdown(src: string): Block[] {
  const blocks: Block[] = [];
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  let list: { type: "ul" | "ol"; items: string[] } | null = null;
  const flushPara = () => {
    if (para.length) blocks.push({ type: "p", content: parseInline(para.join(" ")) });
    para = [];
  };
  const flushList = () => {
    if (list) blocks.push({ type: list.type, items: list.items.map(parseInline) });
    list = null;
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { flushPara(); flushList(); continue; }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      flushPara(); flushList();
      blocks.push({ type: (["h1", "h2", "h3"] as const)[h[1]!.length - 1]!, content: parseInline(h[2]!) });
      continue;
    }
    const ul = /^[-*]\s+(.*)$/.exec(line);
    const ol = /^\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      flushPara();
      const type = ul ? "ul" : "ol";
      if (!list || list.type !== type) { flushList(); list = { type, items: [] }; }
      list.items.push((ul ?? ol)![1]!);
      continue;
    }
    if (list) {
      // Linha seguinte sem marcador continua o último item da lista.
      list.items[list.items.length - 1] += ` ${line}`;
      continue;
    }
    para.push(line);
  }
  flushPara(); flushList();
  return blocks;
}

// ---------------------------------------------------------------- Aceite

/** Chave de um item pendente (documento por conta ou por loja). */
export function pendingKey(p: { version_id: string; store_id: string | null }): string {
  return `${p.version_id}:${p.store_id ?? ""}`;
}

/** Itens enviados ao servidor: exatamente as pendências mostradas na tela. */
export function acceptanceItems(pending: PendingItem[]): { version_id: string; store_id: string | null }[] {
  return pending.map((p) => ({ version_id: p.version_id, store_id: p.store_id }));
}

/** Cadastro: as versões marcadas no formulário cobrem todas as pendências atuais? */
export function signupCovers(pending: PendingItem[], declaredVersionIds: string[]): boolean {
  if (pending.length === 0) return false;
  const set = new Set(declaredVersionIds);
  return pending.every((p) => p.store_id === null && set.has(p.version_id));
}

export type SignupDeclaration = { versions: string[]; consents: string[]; declared_at: string; done?: boolean };

export function readSignupDeclaration(meta: unknown): SignupDeclaration | null {
  if (!meta || typeof meta !== "object") return null;
  const d = (meta as Record<string, unknown>)["legal_signup"];
  if (!d || typeof d !== "object") return null;
  const o = d as Record<string, unknown>;
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && UUID.test(x)) : []);
  const at = typeof o["declared_at"] === "string" ? o["declared_at"] : "";
  if (!at || Number.isNaN(Date.parse(at))) return null;
  return { versions: ids(o["versions"]), consents: ids(o["consents"]), declared_at: at, done: o["done"] === true };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------- Servidor

/** IP do cliente para a prova do aceite: cabeçalho do Netlify, senão o primeiro do X-Forwarded-For. */
export function clientIpFrom(headers: { get(name: string): string | null }): string | null {
  const direct = headers.get("x-nf-client-connection-ip") ?? headers.get("cf-connecting-ip") ?? headers.get("x-real-ip");
  const fwd = headers.get("x-forwarded-for")?.split(",")[0];
  const ip = (direct ?? fwd ?? "").trim();
  return /^[0-9a-f:.]{3,45}$/i.test(ip) ? ip : null;
}

// ---------------------------------------------------------------- Exportação

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "string" ? v : String(v);
  // Evita fórmula ao abrir no Excel/Sheets.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV separado por ponto e vírgula (padrão do Excel em português), com BOM para acentos. */
export function toCsv(header: string[], rows: unknown[][]): string {
  return "﻿" + [header, ...rows].map((r) => r.map(csvCell).join(";")).join("\r\n") + "\r\n";
}

export function downloadText(filename: string, text: string, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatCnpj(v: string): string {
  const d = v.replace(/\D/g, "").slice(0, 14);
  if (d.length !== 14) return v;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}
