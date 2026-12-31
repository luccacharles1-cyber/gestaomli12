// Copia a data de nascimento dos clientes do Mercado Phone para clients.birth_date.
// Só lê o Mercado Phone (GET) e só preenche quem está sem data. Autenticação: x-cron-token.
// Corpo: { apply?: boolean, recent_days?: number }. Sem apply=true é simulação.
import { createClient } from "npm:@supabase/supabase-js@2";

const MP_BASE = "https://platform.mercadophone.tech";
const DEFAULT_STORE = "62daf78e-3e80-44f4-bae7-a8c77b38b0be";
// Devagar de propósito: a mesma chave atende a sincronização de vendas e estoque.
const CONCURRENCY = 2;
const PAUSE_MS = 300;
const BUDGET_MS = 110_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const norm = (s: unknown) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();

// DDD + 8 últimos dígitos: ignora +55, zero inicial e o nono dígito.
function phoneKey(v: unknown): string | null {
  let d = String(v ?? "")
    .replace(/\D/g, "")
    .replace(/^0+/, "");
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) d = d.slice(2);
  if (d.length !== 10 && d.length !== 11) return null;
  return d.slice(0, 2) + d.slice(-8);
}

function parseBirth(v: unknown): string | null {
  const s = String(v ?? "").trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  const br = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(s);
  const p = iso ? [iso[1], iso[2], iso[3]] : br ? [br[3], br[2], br[1]] : null;
  if (!p) return null;
  const out = p.join("-");
  const t = new Date(`${out}T12:00:00Z`);
  if (Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== out) return null;
  const y = Number(p[0]);
  // Fora de 1910 até 5 anos atrás é valor padrão ou digitação errada.
  if (y < 1910 || y > new Date().getUTCFullYear() - 5) return null;
  return out;
}

async function mpGet(
  key: string,
  unit: string | undefined,
  path: string,
  query: Record<string, string | number> = {},
) {
  const url = new URL(path, MP_BASE);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
  const headers: Record<string, string> = { "X-API-Key": key, Accept: "application/json" };
  if (unit) headers["X-Unit-Id"] = unit;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
    if (res.ok) return await res.json();
    await res.body?.cancel();
    if (res.status === 429 && attempt < 4) {
      await sleep(4000 * (attempt + 1));
      continue;
    }
    throw new Error(`Mercado Phone respondeu ${res.status}`);
  }
}

type MpCustomer = { id: number; nome?: string; telefone?: string };
type Client = { id: string; name: string; whatsapp: string | null; created_at: string };

Deno.serve(async (req) => {
  const started = Date.now();
  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );
  const token = req.headers.get("x-cron-token") ?? "";
  const auth = token ? await admin.rpc("mercado_phone_cron_token_ok", { _token: token }) : null;
  if (auth?.data !== true)
    return Response.json({ ran: false, reason: "unauthorized" }, { status: 401 });

  const key = Deno.env.get("MERCADO_PHONE_API_KEY");
  if (!key) return Response.json({ ran: false, reason: "not_configured" });
  const storeId = Deno.env.get("MERCADO_PHONE_STORE_ID") || DEFAULT_STORE;
  const unit = Deno.env.get("MERCADO_PHONE_UNIT_ID") || undefined;
  const body = await req.json().catch(() => ({}));
  const apply = body?.apply === true;
  const recentDays = Number(body?.recent_days) || 0;

  // Só contagens no resultado: nada de nome, telefone ou data.
  const r = {
    ran: true,
    apply,
    mp_customers: 0,
    pending: 0,
    matched: 0,
    checked: 0,
    with_date: 0,
    no_date: 0,
    invalid_date: 0,
    ambiguous: 0,
    not_found: 0,
    updated: 0,
    failed: 0,
    unfinished: 0,
    ms: 0,
    error: null as string | null,
    first_failure: null as string | null,
  };
  try {
    const pending: Client[] = [];
    for (let from = 0; ; from += 1000) {
      let q = admin
        .from("clients")
        .select("id,name,whatsapp,created_at")
        .eq("store_id", storeId)
        .is("birth_date", null);
      if (recentDays > 0)
        q = q.gte("created_at", new Date(Date.now() - recentDays * 864e5).toISOString());
      const { data, error } = await q.order("id").range(from, from + 999);
      if (error) throw new Error(error.message);
      pending.push(...(data as Client[]));
      if (data.length < 1000) break;
    }
    r.pending = pending.length;
    if (!pending.length) return Response.json(r);

    const byPhone = new Map<string, MpCustomer[]>();
    const seen = new Set<number>();
    for (let page = 1; page <= 100; page++) {
      const res = await mpGet(key, unit, "/api/v1/customers", {
        page,
        limit: 300,
        order: "id",
        direction: "asc",
      });
      const items: MpCustomer[] = res.items ?? [];
      for (const c of items) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        const k = phoneKey(c.telefone);
        if (k) byPhone.set(k, [...(byPhone.get(k) ?? []), c]);
      }
      if (!items.length || seen.size >= Number(res.total ?? 0)) break;
    }
    r.mp_customers = seen.size;

    const jobs: { client: Client; cands: MpCustomer[] }[] = [];
    for (const client of pending) {
      const k = phoneKey(client.whatsapp);
      const all = (k && byPhone.get(k)) || [];
      if (!all.length) {
        r.not_found++;
        continue;
      }
      const same = all.filter((c) => norm(c.nome) === norm(client.name));
      jobs.push({ client, cands: same.length ? same : all });
    }
    r.matched = jobs.length;
    // Ordem sorteada: se o tempo acabar, a próxima rodada não repete sempre os mesmos.
    for (let i = jobs.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [jobs[i], jobs[j]] = [jobs[j], jobs[i]];
    }

    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        if (Date.now() - started > BUDGET_MS) return;
        const { client, cands } = jobs[next++];
        try {
          const dates = new Set<string>();
          let invalid = false;
          for (const c of cands.slice(0, 5)) {
            const d = await mpGet(key, unit, `/api/v1/customers/${c.id}`);
            await sleep(PAUSE_MS);
            const birth = parseBirth(d?.dataNascimento);
            if (birth) dates.add(birth);
            else if (String(d?.dataNascimento ?? "").trim()) invalid = true;
          }
          r.checked++;
          if (dates.size > 1) {
            r.ambiguous++;
            continue;
          }
          if (!dates.size) {
            if (invalid) r.invalid_date++;
            else r.no_date++;
            continue;
          }
          r.with_date++;
          if (!apply) continue;
          const { data, error } = await admin
            .from("clients")
            .update({ birth_date: [...dates][0] })
            .eq("id", client.id)
            .eq("store_id", storeId)
            .is("birth_date", null)
            .select("id");
          if (error) throw new Error(error.message);
          r.updated += data.length;
        } catch (e) {
          r.failed++;
          r.first_failure ??= e instanceof Error ? e.message : String(e);
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    r.unfinished = jobs.length - next;
  } catch (e) {
    r.error = e instanceof Error ? e.message : String(e);
  }
  r.ms = Date.now() - started;
  return Response.json(r);
});
