import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useRef, useState } from "react";
import { ArrowLeft, Cake, Check, MessageCircle, Pencil, Search, Undo2, Upload } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { useBirthdays } from "@/hooks/use-birthdays";
import {
  birthDateError,
  birthDatesFromSheet,
  greetingText,
  greetingUrl,
  inTab,
  whenLabel,
  type BirthdayRow,
  type BirthdayTab,
} from "@/lib/birthdays";
import { formatDate, todayISO } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/app/PageHeader";
import { Field } from "@/components/app/SaleFormParts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";

export const Route = createFileRoute("/_authenticated/app/vendas_/aniversarios")({
  head: () => ({
    meta: [
      { title: "Aniversários — MLI Gestão" },
      { name: "description", content: "Aniversários dos clientes e mensagem de parabéns." },
    ],
  }),
  component: Aniversarios,
});

type Tab = BirthdayTab | "sem_data";
type Editing = { id: string; name: string; birth_date: string };
const TABS: Array<[Tab, string]> = [
  ["hoje", "Hoje"],
  ["proximos", "Próximos 30 dias"],
  ["passados", "Últimos 7 dias"],
  ["todos", "Todos"],
  ["sem_data", "Sem data"],
];
const EMPTY: Record<BirthdayTab, string> = {
  hoje: "Nenhum cliente faz aniversário hoje",
  proximos: "Nenhum aniversário nos próximos 30 dias",
  passados: "Nenhum aniversário nos últimos 7 dias",
  todos: "Nenhum cliente com data de nascimento",
};
const LIMIT = 50;

function Aniversarios() {
  const { store } = useStore();
  const qc = useQueryClient();
  const today = todayISO();
  const [tab, setTab] = useState<Tab>("hoje");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(LIMIT);
  const [greeting, setGreeting] = useState<BirthdayRow | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [filling, setFilling] = useState(false);
  const { data, isLoading, error } = useBirthdays(store.id);

  const term = useDeferredValue(search.trim());
  const missing = useQuery({
    queryKey: ["birthdays-missing", store.id, term],
    enabled: tab === "sem_data",
    queryFn: async () => {
      let q = supabase
        .from("clients")
        .select("id, name, whatsapp", { count: "exact" })
        .eq("store_id", store.id)
        .is("birth_date", null);
      if (term) q = q.ilike("name", `%${term.replace(/[\\%_]/g, "\\$&")}%`);
      const { data, error, count } = await q.order("created_at", { ascending: false }).limit(LIMIT);
      if (error) throw error;
      return { rows: data, count: count ?? data.length };
    },
  });

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["birthdays", store.id] }),
      qc.invalidateQueries({ queryKey: ["birthdays-missing", store.id] }),
      qc.invalidateQueries({ queryKey: ["sale-edit-options", store.id] }),
    ]);

  async function mark(r: BirthdayRow, on: boolean) {
    const { data, error } = await supabase
      .from("clients")
      .update({ birthday_greeted_on: on ? today : null })
      .eq("id", r.id)
      .eq("store_id", store.id)
      .select("id");
    if (error || !data?.length) {
      toast.error("Não foi possível salvar a marcação.");
      return;
    }
    toast.success(on ? `Parabéns de ${r.name} marcado.` : "Marcação desfeita.");
    await refresh();
  }

  const match = (r: BirthdayRow) =>
    !term || r.name.toLocaleLowerCase("pt-BR").includes(term.toLocaleLowerCase("pt-BR"));
  const list = tab === "sem_data" ? [] : (data ?? []).filter((r) => inTab(r, tab) && match(r));
  const failed = tab === "sem_data" ? missing.error : error;
  const loading = tab === "sem_data" ? missing.isLoading : isLoading;

  return (
    <div>
      <Button asChild variant="ghost" size="sm" className="mb-2 -ml-2">
        <Link to="/app/vendas">
          <ArrowLeft className="mr-1 h-4 w-4" />
          Vendas
        </Link>
      </Button>
      <PageHeader
        title="Aniversários"
        subtitle="Veja quem faz aniversário e envie os parabéns pelo WhatsApp."
        actions={
          <Button variant="outline" onClick={() => setFilling(true)}>
            <Upload className="mr-1 h-4 w-4" />
            Preencher pela planilha
          </Button>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Buscar cliente"
            placeholder="Nome do cliente"
            className="h-9 rounded-full pl-9"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setLimit(LIMIT);
            }}
          />
        </div>
        <div
          role="group"
          aria-label="Aniversários"
          className="flex max-w-full overflow-x-auto rounded-full bg-muted p-0.5"
        >
          {TABS.map(([k, l]) => (
            <button
              key={k}
              type="button"
              aria-pressed={tab === k}
              onClick={() => {
                setTab(k);
                setLimit(LIMIT);
              }}
              className={cn(
                "whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium",
                tab === k
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {l}
              {k !== "sem_data" && (
                <span className="ml-1 text-xs opacity-70">
                  {data ? data.filter((r) => inTab(r, k)).length : "…"}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-xl border bg-card">
        {loading ? (
          <div className="space-y-2 p-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-14" />
            ))}
          </div>
        ) : failed ? (
          <p role="alert" className="p-6 text-destructive">
            Erro ao carregar os aniversários.
          </p>
        ) : tab === "sem_data" ? (
          !missing.data?.rows.length ? (
            <p className="p-8 text-center text-sm text-muted-foreground">
              Nenhum cliente sem data de nascimento{term && " com esse nome"}.
            </p>
          ) : (
            <>
              <p className="border-b p-3 text-sm text-muted-foreground">
                {missing.data.count} cliente{missing.data.count === 1 ? "" : "s"} sem data
                {missing.data.count > LIMIT &&
                  ` · mostrando os ${LIMIT} mais recentes, busque pelo nome para achar os outros`}
              </p>
              <ul className="divide-y">
                {missing.data.rows.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                    <div className="min-w-0">
                      <p className="break-words font-medium">{c.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {c.whatsapp || "Sem WhatsApp"}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setEditing({ id: c.id, name: c.name, birth_date: "" })}
                    >
                      <Cake className="mr-1 h-4 w-4" />
                      Informar data
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )
        ) : !list.length ? (
          <div className="p-12 text-center">
            <Cake className="mx-auto h-8 w-8 text-muted-foreground" />
            <p className="mt-3 font-semibold">
              {term ? "Nenhum cliente com esse nome nesta aba" : EMPTY[tab]}
            </p>
            {!term && !data?.length && (
              <Button className="mt-4" variant="outline" onClick={() => setTab("sem_data")}>
                Informar datas de nascimento
              </Button>
            )}
          </div>
        ) : (
          <>
            <ul className="divide-y">
              {list.slice(0, limit).map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 break-words font-medium">
                      {r.name}
                      {r.greeted && (
                        <Badge variant="secondary" className="bg-success/15 text-success">
                          <Check className="mr-1 h-3 w-3" />
                          Parabéns em {formatDate(r.birthday_greeted_on)}
                        </Badge>
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {whenLabel(r.days)} · {formatDate(r.date)} ·{" "}
                      {r.days < 0 ? "fez" : r.days === 0 ? "faz" : "fará"} {r.age} anos ·{" "}
                      {r.whatsapp || "Sem WhatsApp"}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {r.greeted ? (
                      <Button size="sm" variant="ghost" onClick={() => void mark(r, false)}>
                        <Undo2 className="mr-1 h-4 w-4" />
                        Desfazer
                      </Button>
                    ) : (
                      r.days <= 0 && (
                        <Button size="sm" onClick={() => setGreeting(r)}>
                          <MessageCircle className="mr-1 h-4 w-4" />
                          Enviar parabéns
                        </Button>
                      )
                    )}
                    <Button
                      size="icon"
                      variant="outline"
                      className="h-8 w-8"
                      aria-label={`Corrigir a data de ${r.name}`}
                      onClick={() =>
                        setEditing({ id: r.id, name: r.name, birth_date: r.birth_date })
                      }
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
            {list.length > limit && (
              <div className="border-t p-3 text-center">
                <Button variant="outline" size="sm" onClick={() => setLimit((n) => n + LIMIT)}>
                  Mostrar mais ({list.length - limit})
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      {greeting && (
        <GreetingDialog
          row={greeting}
          storeName={store.name}
          onClose={() => setGreeting(null)}
          onSent={() => {
            void mark(greeting, true);
            setGreeting(null);
          }}
        />
      )}
      {editing && (
        <BirthDateDialog
          client={editing}
          storeId={store.id}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void refresh();
          }}
        />
      )}
      {filling && (
        <SheetDialog
          storeId={store.id}
          onClose={() => setFilling(false)}
          onSaved={() => {
            setFilling(false);
            void refresh();
          }}
        />
      )}
    </div>
  );
}

function GreetingDialog({
  row,
  storeName,
  onClose,
  onSent,
}: {
  row: BirthdayRow;
  storeName: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const [text, setText] = useState(() => greetingText(row.name, storeName, row.days));
  const url = greetingUrl(row.whatsapp, text.trim());
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Parabéns para {row.name}</DialogTitle>
          <DialogDescription>
            O WhatsApp abre com a mensagem pronta; o envio é feito por você lá.
          </DialogDescription>
        </DialogHeader>
        <Field label="Mensagem" id="parabens-texto">
          <Textarea
            id="parabens-texto"
            rows={7}
            maxLength={1000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
        {!url && (
          <p role="alert" className="text-sm text-destructive">
            Este cliente não tem um WhatsApp válido no cadastro.
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onSent}>
            Só marcar como enviado
          </Button>
          {url && text.trim() ? (
            <Button asChild>
              <a href={url} target="_blank" rel="noreferrer" onClick={onSent}>
                <MessageCircle className="mr-1 h-4 w-4" />
                Abrir no WhatsApp
              </a>
            </Button>
          ) : (
            <Button disabled>Abrir no WhatsApp</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BirthDateDialog({
  client,
  storeId,
  onClose,
  onSaved,
}: {
  client: Editing;
  storeId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [value, setValue] = useState(client.birth_date);
  const [busy, setBusy] = useState(false);
  async function save() {
    const invalid = birthDateError(value, todayISO());
    if (invalid) {
      toast.error(invalid);
      return;
    }
    setBusy(true);
    const { data, error } = await supabase
      .from("clients")
      .update({ birth_date: value || null })
      .eq("id", client.id)
      .eq("store_id", storeId)
      .select("id");
    setBusy(false);
    if (error || !data?.length) {
      toast.error("Não foi possível salvar a data.");
      return;
    }
    toast.success("Data de nascimento salva.");
    onSaved();
  }
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Data de nascimento</DialogTitle>
          <DialogDescription>{client.name}</DialogDescription>
        </DialogHeader>
        <form
          id="nascimento"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field label="Data de nascimento" id="nascimento-data">
            <Input
              id="nascimento-data"
              type="date"
              max={todayISO()}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </Field>
        </form>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Voltar
          </Button>
          <Button type="submit" form="nascimento" disabled={busy || (!value && !client.birth_date)}>
            Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Sheet = Extract<ReturnType<typeof birthDatesFromSheet>, { ok: true }>;

/** Lê a planilha no navegador, mostra o que vai mudar e só grava depois da confirmação. */
function SheetDialog({
  storeId,
  onClose,
  onSaved,
}: {
  storeId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);

  async function read(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setSheet(null);
    try {
      const XLSX = await import("xlsx");
      const book = XLSX.read(await file.arrayBuffer(), { type: "array", raw: true, dense: true });
      const first = book.Sheets[book.SheetNames[0] ?? ""];
      if (!first) throw new Error("vazia");
      const clients = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
          .from("clients")
          .select("id, name, whatsapp, birth_date")
          .eq("store_id", storeId)
          .order("id")
          .range(from, from + 999);
        if (error) throw error;
        clients.push(...data);
        if (data.length < 1000) break;
      }
      const r = birthDatesFromSheet(
        XLSX.utils.sheet_to_json<unknown[]>(first, {
          header: 1,
          raw: true,
          defval: null,
          blankrows: false,
        }),
        clients,
        todayISO(),
      );
      if (r.ok) setSheet(r);
      else toast.error(r.error);
    } catch {
      toast.error("Não foi possível ler a planilha.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function save() {
    if (!sheet) return;
    setBusy(true);
    let done = 0,
      failed = 0;
    for (let i = 0; i < sheet.updates.length; i += 10) {
      // Só grava onde continua vazio: não troca uma data informada enquanto a prévia estava aberta.
      const results = await Promise.all(
        sheet.updates
          .slice(i, i + 10)
          .map((u) =>
            supabase
              .from("clients")
              .update({ birth_date: u.birth_date })
              .eq("id", u.id)
              .eq("store_id", storeId)
              .is("birth_date", null)
              .select("id"),
          ),
      );
      for (const r of results)
        if (r.error) failed++;
        else done += r.data.length;
    }
    setBusy(false);
    if (failed)
      toast.error(
        `${done} preenchida(s) e ${failed} com erro. Envie a planilha de novo para completar.`,
      );
    else toast.success(`${done} data(s) de nascimento preenchida(s).`);
    onSaved();
  }

  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Preencher pela planilha</DialogTitle>
          <DialogDescription>
            Use a planilha de vendas exportada do Mercado Phone. O cliente é achado pelo telefone, e
            só quem está sem data é preenchido.
          </DialogDescription>
        </DialogHeader>
        <Input
          ref={input}
          aria-label="Planilha de vendas do Mercado Phone"
          type="file"
          accept=".xls,.xlsx"
          disabled={busy}
          onChange={(e) => void read(e.target.files?.[0])}
        />
        {busy && <p className="text-sm text-muted-foreground">Aguarde…</p>}
        {sheet && (
          <>
            <p className="text-sm">
              <strong>{sheet.updates.length}</strong> cliente(s) para preencher · {sheet.already} já
              com data · {sheet.skipped} sem correspondência segura
            </p>
            {sheet.updates.length > 0 && (
              <ul className="max-h-60 divide-y overflow-y-auto rounded-lg border text-sm">
                {sheet.updates.map((u) => (
                  <li key={u.id} className="flex justify-between gap-3 px-3 py-2">
                    <span className="min-w-0 break-words">{u.name}</span>
                    <span className="shrink-0 text-muted-foreground">
                      {formatDate(u.birth_date)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Voltar
          </Button>
          <Button disabled={busy || !sheet?.updates.length} onClick={() => void save()}>
            Preencher datas
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
