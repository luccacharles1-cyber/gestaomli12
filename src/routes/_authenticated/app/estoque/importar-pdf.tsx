import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { centsToInput, formatCents, parseBRLToCents } from "@/lib/money";
import {
  balanceAfter,
  buildTable,
  checkStockRow,
  guessMapping,
  STOCK_FIELDS,
  stockFromTable,
  stockPayload,
  type StockField,
  type StockRow,
} from "@/lib/pdf-import";
import { ColumnMapper, PdfReader, type ReadPdf } from "@/components/app/PdfReader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export const Route = createFileRoute("/_authenticated/app/estoque/importar-pdf")({
  head: () => ({
    meta: [
      { title: "Importar estoque por PDF — MLI Gestão" },
      {
        name: "description",
        content: "Importar aparelhos e acessórios a partir de um PDF de estoque.",
      },
    ],
  }),
  component: ImportStockPdf,
});

type Match = {
  id: string;
  model?: string;
  name?: string;
  sku?: string | null;
  quantity?: number;
  status?: string;
  archived?: boolean;
};
type PreviewRow = {
  key: string;
  matches: Match[];
  applied: { import_id: string; status: string; at: string } | null;
};
type Choice = { target: string; mode: "somar" | "saldo_final" | null };
const IN_STOCK = ["em_transito", "em_conferencia", "disponivel", "reservado", "em_assistencia"];

function ImportStockPdf() {
  const { store, perms } = useStore();
  const qc = useQueryClient();
  const [read, setRead] = useState<ReadPdf | null>(null);
  const [map, setMap] = useState<Partial<Record<StockField, number>>>({});
  const [rows, setRows] = useState<StockRow[]>([]);
  const [preview, setPreview] = useState<Map<string, PreviewRow> | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [confirmQty, setConfirmQty] = useState(false);
  const [checking, setChecking] = useState(false);
  const [token, setToken] = useState(() => crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{
    imported: number;
    updated: number;
    ignored: number;
    errors: number;
    replayed: boolean;
    byKey: Map<string, { status: string; reason: string | null }>;
  } | null>(null);
  const table = useMemo(
    () =>
      read
        ? buildTable(
            read.pages,
            STOCK_FIELDS.flatMap((f) => f.words),
          )
        : null,
    [read],
  );

  function onRead(r: ReadPdf) {
    setRead(r);
    setResult(null);
    setPreview(null);
    setChoices({});
    setConfirmQty(false);
    const t = buildTable(
      r.pages,
      STOCK_FIELDS.flatMap((f) => f.words),
    );
    const m = guessMapping(t.headers, STOCK_FIELDS);
    setMap(m);
    setRows(stockFromTable(t, m));
  }
  function applyMapping(m: Partial<Record<StockField, number>>) {
    setMap(m);
    setPreview(null);
    if (table) setRows(stockFromTable(table, m));
  }
  function edit(key: string, patch: Partial<StockRow>) {
    setRows((prev) =>
      prev.map((r) =>
        r.key === key
          ? checkStockRow({ ...r, ...patch, ambiguous: patch.kind ? false : r.ambiguous })
          : r,
      ),
    );
    setPreview(null);
  }

  async function check() {
    if (!read) return;
    const list = rows.filter((r) => r.include);
    if (!list.length) {
      toast.error("Nenhuma linha selecionada.");
      return;
    }
    setChecking(true);
    const { data, error } = await supabase.rpc("stock_pdf_preview", {
      _store_id: store.id,
      _file_sha256: read.sha256,
      _rows: list.map((r) => stockPayload(r)),
    });
    setChecking(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    const m = new Map<string, PreviewRow>();
    for (const p of data as unknown as PreviewRow[]) m.set(p.key, p);
    setPreview(m);
    // Acessório: um cadastro igual → já escolhido; nenhum → criar; vários → o usuário escolhe.
    setChoices((prev) => {
      const next = { ...prev };
      for (const r of list) {
        if (r.kind !== "acessorio" || next[r.key]) continue;
        const ms = (m.get(r.key)?.matches ?? []).filter((x) => !x.archived);
        next[r.key] = {
          target: ms.length === 1 ? ms[0]!.id : ms.length === 0 ? "criar" : "",
          mode: null,
        };
      }
      return next;
    });
    setConfirmQty(false);
  }

  type Line = {
    r: StockRow;
    status: "novo" | "existente" | "pendente" | "ignorado" | "fora" | "aplicada";
    why: string[];
    match: Match | null;
  };
  const lines: Line[] = rows.map((r) => {
    if (!r.include) return { r, status: "fora", why: [], match: null };
    const p = preview?.get(r.key);
    if (p?.applied)
      return {
        r,
        status: "aplicada",
        why: ["Já aplicada numa importação anterior deste mesmo arquivo."],
        match: null,
      };
    if (r.reasons.length) return { r, status: "pendente", why: r.reasons, match: null };
    if (!p) return { r, status: "novo", why: [], match: null };
    if (r.kind === "aparelho") {
      if (p.matches.length > 1)
        return {
          r,
          status: "pendente",
          why: ["IMEI ou série em mais de um aparelho do Gestão MLI."],
          match: null,
        };
      const m = p.matches[0];
      if (!m) return { r, status: "novo", why: [], match: null };
      if (m.archived || !IN_STOCK.includes(m.status ?? ""))
        return {
          r,
          status: "ignorado",
          why: [
            "Já cadastrado e fora do estoque (vendido, devolvido ou excluído). Nada será alterado.",
          ],
          match: m,
        };
      return {
        r,
        status: "existente",
        why: ["Já cadastrado: só os campos vazios serão completados."],
        match: m,
      };
    }
    const c = choices[r.key];
    if (!c?.target)
      return {
        r,
        status: "pendente",
        why: ["Mais de um cadastro parecido: escolha qual atualizar ou crie um novo."],
        match: null,
      };
    if (c.target === "criar") return { r, status: "novo", why: [], match: null };
    const m = p.matches.find((x) => x.id === c.target) ?? null;
    if (!m) return { r, status: "pendente", why: ["Escolha o cadastro a atualizar."], match: null };
    if (!c.mode)
      return {
        r,
        status: "pendente",
        why: ["Escolha se a quantidade do PDF soma ao saldo ou vira o saldo final."],
        match: m,
      };
    return { r, status: "existente", why: [], match: m };
  });
  const sendable = lines.filter((l) => l.status === "novo" || l.status === "existente");
  const needsQtyConfirm = sendable.some(
    (l) => l.r.kind === "acessorio" && l.status === "existente",
  );
  const count = (k: StockRow["kind"], s: Line["status"]) =>
    lines.filter((l) => l.r.kind === k && l.status === s).length;

  async function confirm() {
    if (!read || saving || !sendable.length) return;
    if (needsQtyConfirm && !confirmQty) {
      toast.error("Confirme a escolha de somar ou usar como saldo final.");
      return;
    }
    setSaving(true);
    const payload = sendable.map((l) => {
      if (l.r.kind === "aparelho") return stockPayload(l.r);
      const c = choices[l.r.key]!;
      return c.target === "criar"
        ? stockPayload(l.r, { mode: "criar" })
        : stockPayload(l.r, {
            mode: c.mode!,
            localId: c.target,
            expectedQuantity: l.match?.quantity ?? null,
          });
    });
    const { data, error } = await supabase.rpc("stock_pdf_import", {
      _store_id: store.id,
      _file: { name: read.file.name, sha256: read.sha256 },
      _rows: payload,
      _client_token: token,
    });
    setSaving(false);
    if (error) {
      toast.error(`${error.message} Você pode tentar de novo sem duplicar.`);
      return;
    }
    const d = data as {
      imported: number;
      updated: number;
      ignored: number;
      errors: number;
      replayed: boolean;
      results: Array<{ key: string; status: string; reason: string | null }>;
    };
    setResult({
      ...d,
      byKey: new Map(d.results.map((x) => [x.key, { status: x.status, reason: x.reason }])),
    });
    setToken(crypto.randomUUID());
    setPreview(null);
    void qc.invalidateQueries();
    toast.success(`${d.imported} novo(s), ${d.updated} atualizado(s).`);
  }

  if (!perms.manageInventory)
    return (
      <p className="text-sm text-muted-foreground">
        Você não tem permissão para cadastrar estoque.
      </p>
    );
  const totalCost = sendable.reduce((t, l) => t + (l.r.costCents ?? 0) * (l.r.quantity ?? 1), 0);
  const totalPrice = sendable.reduce((t, l) => t + (l.r.priceCents ?? 0) * (l.r.quantity ?? 1), 0);

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <Link
        to="/app/estoque"
        className="inline-flex items-center text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="mr-1 h-4 w-4" />
        Estoque
      </Link>
      <div>
        <h1 className="text-2xl font-semibold">Importar estoque por PDF</h1>
        <p className="text-sm text-muted-foreground">
          Aparelhos são identificados pelo IMEI ou número de série; acessórios, pelo SKU e variação.
          Dados já cadastrados nunca são apagados por campos vazios do PDF.
        </p>
      </div>

      <PdfReader
        allowed={(m) => m.role === "owner" || m["can_manage_inventory"] === true}
        onRead={onRead}
      />

      {read && table && (
        <section className="space-y-3 rounded-xl border bg-card p-5">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
            Colunas do PDF
          </h2>
          {table.headers.length ? (
            <ColumnMapper
              headers={table.headers}
              fields={STOCK_FIELDS}
              value={map}
              onChange={applyMapping}
              sample={table.rows.slice(0, 5).map((r) => r.cells)}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Não encontrei o cabeçalho da tabela. Confira o texto lido nas páginas acima.
            </p>
          )}
        </section>
      )}

      {rows.length > 0 && (
        <section className="space-y-3 rounded-xl border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
              Revisão
            </h2>
            <Button variant="outline" onClick={() => void check()} disabled={checking}>
              {checking && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Conferir com o estoque
              atual
            </Button>
          </div>
          <dl className="grid gap-2 text-sm sm:grid-cols-4">
            <div className="rounded-lg border p-3">
              <dt className="text-xs text-muted-foreground">Aparelhos</dt>
              <dd className="font-semibold">
                {count("aparelho", "novo")} novos · {count("aparelho", "existente")} já cadastrados
                · {count("aparelho", "pendente")} pendentes
              </dd>
            </div>
            <div className="rounded-lg border p-3">
              <dt className="text-xs text-muted-foreground">Acessórios</dt>
              <dd className="font-semibold">
                {count("acessorio", "novo")} novos · {count("acessorio", "existente")} existentes ·{" "}
                {count("acessorio", "pendente")} pendentes
              </dd>
            </div>
            <div className="rounded-lg border p-3">
              <dt className="text-xs text-muted-foreground">Custo total a importar</dt>
              <dd className="font-semibold">{formatCents(totalCost)}</dd>
            </div>
            <div className="rounded-lg border p-3">
              <dt className="text-xs text-muted-foreground">Valor de venda a importar</dt>
              <dd className="font-semibold">{formatCents(totalPrice)}</dd>
            </div>
          </dl>
          {!preview && (
            <p className="text-xs text-muted-foreground">
              Clique em "Conferir com o estoque atual" para ver duplicados e saldos antes de
              importar.
            </p>
          )}

          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-xs">
              <thead className="bg-muted/50 text-left">
                <tr>
                  <th className="p-2" />
                  <th className="p-2">Pág.</th>
                  <th className="p-2">Tipo</th>
                  <th className="p-2">Produto / modelo</th>
                  <th className="p-2">Cap. · Cor · Cond.</th>
                  <th className="p-2">IMEI / série</th>
                  <th className="p-2">SKU · Variação</th>
                  <th className="p-2">Qtd</th>
                  <th className="p-2">Custo</th>
                  <th className="p-2">Preço</th>
                  <th className="p-2">Situação</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {lines.map(({ r, status, why, match }) => {
                  const p = preview?.get(r.key);
                  const c = choices[r.key];
                  const res = result?.byKey.get(r.key);
                  return (
                    <tr key={r.key} className={!r.include ? "opacity-50" : ""}>
                      <td className="p-2 align-top">
                        <Checkbox
                          checked={r.include}
                          onCheckedChange={(v) => edit(r.key, { include: v === true })}
                          aria-label="Incluir linha"
                        />
                      </td>
                      <td className="p-2 align-top">{r.page}</td>
                      <td className="p-2 align-top">
                        <Select
                          value={r.kind}
                          onValueChange={(v) => edit(r.key, { kind: v as StockRow["kind"] })}
                        >
                          <SelectTrigger className="h-8 w-28">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="aparelho">Aparelho</SelectItem>
                            <SelectItem value="acessorio">Acessório</SelectItem>
                          </SelectContent>
                        </Select>
                      </td>
                      <td className="p-2 align-top">
                        <Input
                          className="h-8 min-w-48"
                          value={r.kind === "aparelho" ? r.model : r.description}
                          onChange={(e) =>
                            edit(
                              r.key,
                              r.kind === "aparelho"
                                ? { model: e.target.value }
                                : { description: e.target.value },
                            )
                          }
                        />
                      </td>
                      <td className="p-2 align-top">
                        {r.kind === "aparelho" ? (
                          <div className="flex gap-1">
                            <Input
                              className="h-8 w-20"
                              placeholder="GB"
                              value={r.storage ?? ""}
                              onChange={(e) => edit(r.key, { storage: e.target.value || null })}
                            />
                            <Input
                              className="h-8 w-24"
                              placeholder="Cor"
                              value={r.color ?? ""}
                              onChange={(e) => edit(r.key, { color: e.target.value || null })}
                            />
                            <Select
                              value={r.condition ?? "seminovo"}
                              onValueChange={(v) =>
                                edit(r.key, { condition: v as "novo" | "seminovo" })
                              }
                            >
                              <SelectTrigger className="h-8 w-28">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="seminovo">Seminovo</SelectItem>
                                <SelectItem value="novo">Novo</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="p-2 align-top">
                        {r.kind === "aparelho" ? (
                          <div className="flex flex-wrap gap-1">
                            <Input
                              className="h-8 w-36"
                              inputMode="numeric"
                              placeholder="IMEI"
                              value={r.imei ?? ""}
                              onChange={(e) =>
                                edit(r.key, { imei: e.target.value.replace(/\D/g, "") || null })
                              }
                            />
                            <Input
                              className="h-8 w-36"
                              inputMode="numeric"
                              placeholder="IMEI 2"
                              value={r.imei2 ?? ""}
                              onChange={(e) =>
                                edit(r.key, { imei2: e.target.value.replace(/\D/g, "") || null })
                              }
                            />
                            <Input
                              className="h-8 w-28"
                              placeholder="Série"
                              value={r.serial ?? ""}
                              onChange={(e) =>
                                edit(r.key, { serial: e.target.value.trim().toUpperCase() || null })
                              }
                            />
                          </div>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="p-2 align-top">
                        {r.kind === "acessorio" ? (
                          <div className="flex gap-1">
                            <Input
                              className="h-8 w-24"
                              placeholder="SKU"
                              value={r.sku ?? ""}
                              onChange={(e) => edit(r.key, { sku: e.target.value || null })}
                            />
                            <Input
                              className="h-8 w-24"
                              placeholder="Variação"
                              value={r.variation ?? ""}
                              onChange={(e) => edit(r.key, { variation: e.target.value || null })}
                            />
                          </div>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="p-2 align-top">
                        <Input
                          className="h-8 w-16"
                          inputMode="numeric"
                          value={r.quantity ?? ""}
                          onChange={(e) =>
                            edit(r.key, {
                              quantity:
                                e.target.value.trim() === ""
                                  ? null
                                  : Number(e.target.value.replace(/\D/g, "")),
                            })
                          }
                        />
                      </td>
                      <td className="p-2 align-top">
                        <Input
                          className="h-8 w-24"
                          inputMode="decimal"
                          defaultValue={r.costCents == null ? "" : centsToInput(r.costCents)}
                          onBlur={(e) =>
                            edit(r.key, {
                              costCents: e.target.value.trim()
                                ? parseBRLToCents(e.target.value)
                                : null,
                            })
                          }
                        />
                      </td>
                      <td className="p-2 align-top">
                        <Input
                          className="h-8 w-24"
                          inputMode="decimal"
                          defaultValue={r.priceCents == null ? "" : centsToInput(r.priceCents)}
                          onBlur={(e) =>
                            edit(r.key, {
                              priceCents: e.target.value.trim()
                                ? parseBRLToCents(e.target.value)
                                : null,
                            })
                          }
                        />
                      </td>
                      <td className="min-w-56 p-2 align-top">
                        <Badge variant="secondary">
                          {
                            {
                              novo: "Novo",
                              existente: "Já cadastrado",
                              pendente: "Pendente",
                              ignorado: "Não altera",
                              fora: "Fora da seleção",
                              aplicada: "Já importada",
                            }[status]
                          }
                        </Badge>
                        {res && <Badge className="ml-1">{res.status}</Badge>}
                        {match && r.kind === "aparelho" && (
                          <p className="mt-1 text-muted-foreground">{match.model}</p>
                        )}
                        {r.kind === "acessorio" && p && !p.applied && !r.reasons.length && (
                          <div className="mt-1 space-y-1">
                            <Select
                              value={c?.target ?? ""}
                              onValueChange={(v) =>
                                setChoices({ ...choices, [r.key]: { target: v, mode: null } })
                              }
                            >
                              <SelectTrigger className="h-8">
                                <SelectValue placeholder="Escolha o cadastro" />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="criar">Criar novo acessório</SelectItem>
                                {p.matches
                                  .filter((m) => !m.archived)
                                  .map((m) => (
                                    <SelectItem key={m.id} value={m.id}>
                                      {m.name}
                                      {m.sku ? ` · ${m.sku}` : ""} (saldo {m.quantity})
                                    </SelectItem>
                                  ))}
                              </SelectContent>
                            </Select>
                            {c?.target && c.target !== "criar" && match && (
                              <>
                                <Select
                                  value={c.mode ?? ""}
                                  onValueChange={(v) => {
                                    setChoices({
                                      ...choices,
                                      [r.key]: { ...c, mode: v as "somar" | "saldo_final" },
                                    });
                                    setConfirmQty(false);
                                  }}
                                >
                                  <SelectTrigger className="h-8">
                                    <SelectValue placeholder="Somar ou saldo final?" />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="somar">Somar ao saldo atual</SelectItem>
                                    <SelectItem value="saldo_final">
                                      Usar como saldo final
                                    </SelectItem>
                                  </SelectContent>
                                </Select>
                                {c.mode && r.quantity != null && (
                                  <p className="font-medium">
                                    Saldo {match.quantity} →{" "}
                                    {balanceAfter(match.quantity ?? 0, r.quantity, c.mode)}
                                  </p>
                                )}
                              </>
                            )}
                            {c?.target === "criar" && (
                              <p className="text-muted-foreground">
                                Novo cadastro com saldo {r.quantity ?? 0}.
                              </p>
                            )}
                          </div>
                        )}
                        {why.map((w) => (
                          <p key={w} className="mt-1 text-amber-800 dark:text-amber-300">
                            {w}
                          </p>
                        ))}
                        {res?.reason && <p className="mt-1 text-muted-foreground">{res.reason}</p>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {needsQtyConfirm && (
            <label className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              <Checkbox
                checked={confirmQty}
                onCheckedChange={(v) => setConfirmQty(v === true)}
                className="mt-0.5"
              />
              <span>
                Conferi o saldo antes e depois de cada acessório já cadastrado e confirmo a escolha
                de somar ou usar como saldo final.
              </span>
            </label>
          )}
          <div className="flex flex-wrap items-center justify-end gap-3">
            {!preview && (
              <span className="text-xs text-muted-foreground">
                Primeiro o sistema confere as linhas com o estoque atual.
              </span>
            )}
            {preview && needsQtyConfirm && !confirmQty && (
              <span className="text-xs text-amber-800 dark:text-amber-300">
                Marque a confirmação de saldos acima para liberar a importação.
              </span>
            )}
            {preview && !sendable.length && (
              <span className="text-xs text-amber-800 dark:text-amber-300">
                Nenhuma linha pronta: resolva as pendências da coluna Situação.
              </span>
            )}
            {!preview ? (
              <Button size="lg" onClick={() => void check()} disabled={checking}>
                {checking && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Conferir com o
                estoque atual
              </Button>
            ) : (
              <Button
                size="lg"
                onClick={() => void confirm()}
                disabled={saving || !sendable.length || (needsQtyConfirm && !confirmQty)}
              >
                {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Importar{" "}
                {sendable.length} linha(s)
              </Button>
            )}
          </div>
        </section>
      )}

      {read && !rows.length && (
        <p className="rounded-lg border p-4 text-sm text-muted-foreground">
          Nenhuma linha de estoque encontrada. Confira o texto lido e o ajuste de colunas.
        </p>
      )}

      {result && (
        <section role="status" className="rounded-xl border bg-card p-5 text-sm">
          <h2 className="font-semibold">
            Resultado{result.replayed ? " (esta importação já tinha sido gravada)" : ""}
          </h2>
          <p className="mt-1">
            {result.imported} cadastro(s) novo(s), {result.updated} atualizado(s), {result.ignored}{" "}
            sem alteração ou pendente(s), {result.errors} com erro.
          </p>
          <p className="mt-1 text-muted-foreground">
            O resultado de cada linha aparece na tabela acima. Para tentar de novo as linhas com
            erro ou pendentes, corrija e clique em "Conferir" e "Importar": as linhas já gravadas
            deste arquivo são puladas.
          </p>
          <Button asChild variant="outline" className="mt-3">
            <Link to="/app/estoque">Ver o estoque</Link>
          </Button>
        </section>
      )}
    </div>
  );
}
