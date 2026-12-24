import { describe, expect, it } from "vitest";
import { contactName, googleAuthorizeUrl, googleEnv, googlePhoneKey, decodeIdToken } from "./google-contacts";
import { GoogleAuthError, runGoogleContactsSync, type ClaimedContact } from "./google-contacts.server";

// ---- Google falso: uma agenda por token de acesso ------------------------------------------
type Person = { resourceName: string; names: Array<{ displayName: string }>; phoneNumbers: Array<{ value: string }> };
function fakeGoogle() {
  const books = new Map<string, Person[]>();
  const calls: Array<{ token: string; method: string; url: string; body?: unknown }> = [];
  const opts = { listFails: false, createTimesOutAfterSaving: false, createStatus: 200 };
  let seq = 0;
  const f = (async (url: string, init?: RequestInit) => {
    const token = String((init?.headers as Record<string, string>)?.["Authorization"] ?? "").replace("Bearer ", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ token, method, url, body });
    if (token === "revogado") return Response.json({ error: { code: 401, message: "Request had invalid authentication credentials." } }, { status: 401 });
    const book = books.get(token) ?? [];
    books.set(token, book);
    if (url.includes("/people/me/connections")) {
      if (opts.listFails) return Response.json({ error: { message: "Backend Error" } }, { status: 503 });
      return Response.json({ connections: book, totalPeople: book.length });
    }
    if (url.includes("people:createContact")) {
      if (opts.createStatus !== 200) return Response.json({ error: { message: "Quota exceeded" } }, { status: opts.createStatus });
      const p: Person = { resourceName: `people/c${++seq}`, names: [{ displayName: body.names[0].givenName }], phoneNumbers: [{ value: body.phoneNumbers[0].value }] };
      book.push(p);
      if (opts.createTimesOutAfterSaving) throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      return Response.json({ resourceName: p.resourceName });
    }
    return Response.json({ error: { message: "rota desconhecida" } }, { status: 404 });
  }) as unknown as typeof fetch;
  return { f, books, calls, opts };
}

// ---- Fila falsa com as regras do banco (uma linha por conta + telefone; trava no claim) --------
type Row = ClaimedContact & { status: string; locked: boolean; resource?: string | null; saved?: string | null; error?: string | null; due: number };
function fakeQueue() {
  const rows: Row[] = [];
  const enqueue = (r: Partial<ClaimedContact> & { store_id: string; google_sub: string; phone_e164: string }) => {
    if (rows.some((x) => x.google_sub === r.google_sub && x.phone_e164 === r.phone_e164)) return; // ON CONFLICT DO NOTHING
    rows.push({ id: `row${rows.length + 1}`, attempt: 0, uncertain: false, client_id: null, crm_name: null, profile_name: null, ...r, status: "pendente", locked: false, due: 0 });
  };
  const rpc = async (fn: string, a: Record<string, unknown>) => {
    if (fn === "google_contacts_claim") {
      const picked = rows.filter((r) => ["pendente", "erro"].includes(r.status) && !r.locked && r.due <= 0 && (!a["_store"] || r.store_id === a["_store"]));
      for (const r of picked) Object.assign(r, { locked: true, status: "processando", attempt: r.attempt + 1 });
      return { data: picked.map((r) => ({ ...r })), error: null };
    }
    if (fn === "google_contacts_finish") {
      const r = rows.find((x) => x.id === a["_id"])!;
      const res = a["_result"] as string;
      r.locked = false;
      if (res === "criado" || res === "existente") Object.assign(r, { status: res, resource: a["_resource"], saved: a["_name"], error: null, uncertain: false });
      else if (res === "incerto") Object.assign(r, { status: "pendente", uncertain: true, error: a["_error"], due: 1 });
      else if (res === "expirado") Object.assign(r, { status: "pendente", error: a["_error"], due: 1 });
      else Object.assign(r, { status: "erro", error: a["_error"], due: 1 });
      return { data: null, error: null };
    }
    throw new Error(`rpc inesperada ${fn}`);
  };
  /** Avança o relógio: itens reagendados ficam disponíveis. */
  const later = () => rows.forEach((r) => (r.due = 0));
  return { rows, enqueue, rpc, later };
}

const tokens: Record<string, string> = { lojaA: "tokA", lojaB: "tokB" };
const accessToken = async (s: string) => tokens[s]!;
const creates = (g: ReturnType<typeof fakeGoogle>) => g.calls.filter((c) => c.url.includes("createContact"));

describe("regras do contato", () => {
  it("nome: CRM, depois perfil do WhatsApp, depois Cliente WhatsApp + 4 dígitos", () => {
    expect(contactName("Maria Souza", "Mari ✨", "+5511999887766")).toBe("Maria Souza");
    expect(contactName("  ", "Mari ✨", "+5511999887766")).toBe("Mari ✨");
    expect(contactName(null, null, "+5511999887766")).toBe("Cliente WhatsApp 7766");
  });
  it("acha o telefone em qualquer formato da agenda, com ou sem o nono dígito", () => {
    const k = googlePhoneKey("+5511999887766");
    for (const v of ["(11) 99988-7766", "+55 11 99988-7766", "011 99988 7766", "11 9988-7766", "5511999887766"]) expect(googlePhoneKey(v)).toBe(k);
    expect(googlePhoneKey("+1 415 555 0123")).toBe("14155550123");
    expect(googlePhoneKey("123")).toBeNull();
  });
  it("OAuth pede só contatos + identificação, com acesso offline", () => {
    const env = googleEnv({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s", VITE_PUBLIC_APP_URL: "https://app.exemplo/" });
    expect(env.redirectUri).toBe("https://app.exemplo/api/public/google/callback");
    const u = new URL(googleAuthorizeUrl("id", env.redirectUri!, "st"));
    expect(u.searchParams.get("scope")).toBe("openid email https://www.googleapis.com/auth/contacts");
    expect(u.searchParams.get("access_type")).toBe("offline");
    const payload = btoa(JSON.stringify({ sub: "123", email: "loja@gmail.com" })).replace(/=+$/, "");
    expect(decodeIdToken(`x.${payload}.y`)).toEqual({ sub: "123", email: "loja@gmail.com" });
  });
});

describe("sincronização com o Google Contatos", () => {
  it("1. cliente novo cria um contato só com nome e telefone", async () => {
    const g = fakeGoogle(), q = fakeQueue();
    q.enqueue({ store_id: "lojaA", google_sub: "subA", phone_e164: "+5511999887766", crm_name: "Maria Souza", profile_name: "Mari" });
    const r = await runGoogleContactsSync({ rpc: q.rpc, fetch: g.f, accessToken });
    expect(r).toMatchObject({ claimed: 1, created: 1 });
    expect(creates(g)[0]!.body).toEqual({ names: [{ givenName: "Maria Souza" }], phoneNumbers: [{ value: "+5511999887766", type: "mobile" }] });
    expect(q.rows[0]).toMatchObject({ status: "criado", resource: "people/c1", saved: "Maria Souza" });
  });

  it("2. cliente já salvo mantém o nome da agenda e só é vinculado", async () => {
    const g = fakeGoogle(), q = fakeQueue();
    g.books.set("tokA", [{ resourceName: "people/c77", names: [{ displayName: "João Vizinho" }], phoneNumbers: [{ value: "(11) 9988-7766" }] }]);
    q.enqueue({ store_id: "lojaA", google_sub: "subA", phone_e164: "+5511999887766", crm_name: "João Silva" });
    const r = await runGoogleContactsSync({ rpc: q.rpc, fetch: g.f, accessToken });
    expect(r).toMatchObject({ existing: 1, created: 0 });
    expect(creates(g)).toHaveLength(0);
    expect(q.rows[0]).toMatchObject({ status: "existente", resource: "people/c77", saved: "João Vizinho" });
  });

  it("3. mensagens simultâneas e webhook repetido resultam em um contato", async () => {
    const g = fakeGoogle(), q = fakeQueue();
    for (let i = 0; i < 3; i++) q.enqueue({ store_id: "lojaA", google_sub: "subA", phone_e164: "+5511999887766" });
    const [a, b] = await Promise.all([
      runGoogleContactsSync({ rpc: q.rpc, fetch: g.f, accessToken }),
      runGoogleContactsSync({ rpc: q.rpc, fetch: g.f, accessToken }),
    ]);
    expect(a.claimed + b.claimed).toBe(1);
    await runGoogleContactsSync({ rpc: q.rpc, fetch: g.f, accessToken });
    expect(g.books.get("tokA")).toHaveLength(1);
  });

  it("3b. criação sem resposta: na nova tentativa acha o contato e não duplica", async () => {
    const g = fakeGoogle(), q = fakeQueue();
    q.enqueue({ store_id: "lojaA", google_sub: "subA", phone_e164: "+5511999887766", profile_name: "Ana" });
    g.opts.createTimesOutAfterSaving = true;
    expect(await runGoogleContactsSync({ rpc: q.rpc, fetch: g.f, accessToken })).toMatchObject({ uncertain: 1 });
    expect(q.rows[0]).toMatchObject({ status: "pendente", uncertain: true });
    g.opts.createTimesOutAfterSaving = false;
    q.later();
    expect(await runGoogleContactsSync({ rpc: q.rpc, fetch: g.f, accessToken })).toMatchObject({ existing: 1, created: 0 });
    expect(g.books.get("tokA")).toHaveLength(1);
    expect(q.rows[0]).toMatchObject({ status: "existente", saved: "Ana" });
  });

  it("4. Google fora do ar: registra o erro, não lança e tenta de novo depois", async () => {
    const g = fakeGoogle(), q = fakeQueue();
    q.enqueue({ store_id: "lojaA", google_sub: "subA", phone_e164: "+5511999887766" });
    g.opts.listFails = true;
    await expect(runGoogleContactsSync({ rpc: q.rpc, fetch: g.f, accessToken })).resolves.toMatchObject({ failed: 1 });
    expect(creates(g)).toHaveLength(0); // sem ler a agenda, nada é criado às cegas
    expect(q.rows[0]!.status).toBe("erro");
    g.opts.listFails = false;
    q.later();
    expect(await runGoogleContactsSync({ rpc: q.rpc, fetch: g.f, accessToken })).toMatchObject({ created: 1 });
  });

  it("4b. acesso revogado marca a conexão como expirada, sem criar nada", async () => {
    const g = fakeGoogle(), q = fakeQueue();
    q.enqueue({ store_id: "lojaA", google_sub: "subA", phone_e164: "+5511999887766" });
    const r = await runGoogleContactsSync({ rpc: q.rpc, fetch: g.f, accessToken: async () => { throw new GoogleAuthError("revogado"); } });
    expect(r).toMatchObject({ expired: 1 });
    expect(g.calls).toHaveLength(0);
  });

  it("5. cada loja grava só na própria conta Google", async () => {
    const g = fakeGoogle(), q = fakeQueue();
    q.enqueue({ store_id: "lojaA", google_sub: "subA", phone_e164: "+5511999887766", crm_name: "Cliente A" });
    q.enqueue({ store_id: "lojaB", google_sub: "subB", phone_e164: "+5521912345678", crm_name: "Cliente B" });
    await runGoogleContactsSync({ rpc: q.rpc, fetch: g.f, accessToken, storeId: "lojaA" });
    expect(g.books.get("tokA")!.map((p) => p.names[0]!.displayName)).toEqual(["Cliente A"]);
    expect(g.books.get("tokB")).toBeUndefined();
    expect(q.rows[1]!.status).toBe("pendente");
    await runGoogleContactsSync({ rpc: q.rpc, fetch: g.f, accessToken });
    expect(g.books.get("tokB")!.map((p) => p.names[0]!.displayName)).toEqual(["Cliente B"]);
    for (const c of creates(g)) expect(c.token).toBe(c.body && (c.body as { names: Array<{ givenName: string }> }).names[0]!.givenName === "Cliente A" ? "tokA" : "tokB");
  });
});
