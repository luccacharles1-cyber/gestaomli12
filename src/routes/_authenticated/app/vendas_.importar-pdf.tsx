import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Loader2, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { formatCents, parseBRLToCents, centsToInput } from "@/lib/money";
import { formatDate } from "@/lib/format";
import {
  buildTable,
  detectSalesLayout,
  finalizeSale,
  guessMapping,
  parseSalesReceipts,
  paymentSummary,
  salePayload,
  salesFromTable,
  SALES_FIELDS,
  type PdfSale,
  type SalesField,
  type SalesLayout,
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

export const Route = createFileRoute("/_authenticated/app/vendas_/importar-pdf")({
  head: () => ({
    meta: [
      { title: "Importar vendas por PDF — MLI Gestão" },
      {
        name: "description",
        content: "Importar vendas antigas a partir de PDFs do Mercado Phone.",
      },
    ],
  }),
  component: ImportSalesPdf,
});

type Preview = {
  index: number;
  duplicate: boolean;
  imported_by_api: boolean;
  similar_in_history: number;
  imeis_sold_in_gestao: string[];
  imeis_in_history: string[];
  imeis_in_stock: Array<{ imei: string; status: string }>;
};
type Group = "nova" | "revisao" | "duplicada" | "invalida" | "cancelada" | "fora";
const GROUP_LABEL: Record<Group, string> = {
  nova: "Nova",
  revisao: "Revisar",
  duplicada: "Já importada",
  invalida: "Inválida",
  cancelada: "Cancelada",
  fora: "Fora da seleção",
};
const GROUP_CLASS: Record<Group, string> = {
  nova: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300",
  revisao: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  duplicada: "bg-muted text-muted-foreground",
  invalida: "bg-destructive/15 text-destructive",
  cancelada: "bg-muted text-muted-foreground",
  fora: "bg-muted text-muted-foreground",
};

function blocking(s: PdfSale): string | null {
  if (!s.soldOn) return "Sem data da venda.";
  if (!s.client.trim()) return "Sem cliente.";
  if (!s.items.length) return "Sem itens.";
  if (s.items.some((i) => i.imei && !/^\d{15}$/.test(i.imei)))
    return "IMEI com menos ou mais de 15 dígitos.";
  if (s.items.some((i) => !i.description.trim())) return "Item sem descrição.";
  return null;
}

function ImportSalesPdf() {
  const { store, perms } = useStore();
  const qc = useQueryClient();
  const [read, setRead] = useState<ReadPdf | null>(null);
  const [layout, setLayout] = useState<SalesLayout>("tabela");
  const [map, setMap] = useState<Partial<Record<SalesField, number>>>({});
  const [sales, setSales] = useState<PdfSale[]>([]);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Map<string, Preview> | null>(null);
  const [checking, setChecking] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [token, setToken] = useState(() => crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  // Baixa no estoque + custo/lucro pelas fichas do estoque, para as vendas gravadas nesta importação.
  const [applyStock, setApplyStock] = useState(true);
  const [result, setResult] = useState<{
    imported: number;
    duplicates: number;
    skipped: number;
    total: number;
    statuses: Map<string, string>;
    replayed: boolean;
    profits: number;
    stock: { devices: number; accessories: number; missing: string[] } | null;
  } | null>(null);

  const table = useMemo(
    () =>
      read && layout === "tabela"
        ? buildTable(
            read.pages,
            SALES_FIELDS.flatMap((f) => f.words),
          )
        : null,
    [read, layout],
  );

  function onRead(r: ReadPdf) {
    setRead(r);
    setResult(null);
    setPreview(null);
    setExcluded(new Set());
    setNotes({});
    const l = detectSalesLayout(r.pages);
    setLayout(l);
    if (l === "tabela") {
      const t = buildTable(
        r.pages,
        SALES_FIELDS.flatMap((f) => f.words),
      );
      const m = guessMapping(t.headers, SALES_FIELDS);
      setMap(m);
      setSales(salesFromTable(t, m));
    } else setSales(parseSalesReceipts(r.pages, l));
  }
  function applyMapping(m: Partial<Record<SalesField, number>>) {
    setMap(m);
    setPreview(null);
    if (table) setSales(salesFromTable(table, m));
  }
  function edit(key: string, fn: (s: PdfSale) => PdfSale) {
    setSales((prev) => prev.map((s) => (s.key === key ? finalizeSale(fn(s)) : s)));
    setPreview(null);
  }

  const groupOf = (s: PdfSale): { group: Group; why: string[] } => {
    if (excluded.has(s.key)) return { group: "fora", why: [] };
    if (s.status === "cancelada") return { group: "cancelada", why: ["Venda cancelada no PDF."] };
    const b = blocking(s);
    if (b) return { group: "invalida", why: [b] };
    const p = preview?.get(s.key);
    if (p?.duplicate)
      return { group: "duplicada", why: ["Já está no histórico (mesmo número ou mesmos dados)."] };
    if (p?.imported_by_api)
      return {
        group: "duplicada",
        why: ["Já entrou pela integração automática do Mercado Phone."],
      };
    if (p?.imeis_sold_in_gestao.length)
      return { group: "duplicada", why: ["IMEI já vendido numa venda do Gestão MLI."] };
    const why = [...s.reasons];
    if (p?.similar_in_history)
      why.push(
        "Há venda parecida no histórico (mesma data, cliente e total). Confirme que não é a mesma.",
      );
    for (const i of p?.imeis_in_history ?? [])
      why.push(`IMEI final ${i.slice(-4)} já está em outra venda importada.`);
    // Com a baixa automática ligada, aparelho no estoque é o esperado (ele sai do estoque na importação).
    if (!applyStock)
      for (const d of p?.imeis_in_stock ?? [])
        why.push(
          `IMEI final ${d.imei.slice(-4)} está no estoque do Gestão. Sem a baixa automática, a importação não altera o estoque.`,
        );
    return { group: why.length ? "revisao" : "nova", why };
  };
  const rows = sales.map((s) => ({ s, ...groupOf(s) }));
  const toSend = rows.filter((r) => r.group === "nova" || r.group === "revisao");
  const missingNote = toSend.filter((r) => r.group === "revisao" && !(notes[r.s.key] ?? "").trim());
  const sum = (xs: typeof rows, f: (s: PdfSale) => number) => xs.reduce((t, r) => t + f(r.s), 0);

  async function check() {
    const eligible = sales.filter(
      (s) => !excluded.has(s.key) && s.status === "concluida" && !blocking(s),
    );
    if (!eligible.length) {
      toast.error("Nenhuma venda válida para conferir.");
      return;
    }
    setChecking(true);
    const { data, error } = await supabase.rpc("sale_history_preview", {
      _store_id: store.id,
      _sales: eligible.map((s) => salePayload(s)),
    });
    setChecking(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    const m = new Map<string, Preview>();
    for (const p of data as unknown as Preview[]) m.set(eligible[p.index]!.key, p);
    setPreview(m);
  }

  // Lucro do relatório (coluna Lucro): vale para as vendas novas e também para as que já estavam no histórico.
  const profitRows = rows.filter(
    (r) =>
      (r.group === "nova" || r.group === "revisao" || r.group === "duplicada") &&
      r.s.profitCents != null,
  );
  async function saveProfits(): Promise<number> {
    if (!profitRows.length || !perms.viewCosts) return 0;
    const { data, error } = await supabase.rpc("historical_sale_set_profits", {
      _store_id: store.id,
      _source: "relatorio",
      _rows: profitRows.map(({ s }) => ({
        source_sale_id: s.sourceId,
        sold_on: s.soldOn,
        client_name: s.client,
        total: (s.netCents / 100).toFixed(2),
        profit: ((s.profitCents ?? 0) / 100).toFixed(2),
      })),
    });
    if (error) {
      toast.error(`Vendas gravadas, mas o lucro não foi salvo: ${error.message}`);
      return 0;
    }
    return (data as { updated: number }).updated;
  }

  async function confirm() {
    if (!read || saving) return;
    if (!toSend.length) {
      if (!profitRows.length) return;
      setSaving(true);
      const n = await saveProfits();
      setSaving(false);
      setResult({
        imported: 0,
        duplicates: 0,
        skipped: 0,
        total: 0,
        statuses: new Map(),
        replayed: false,
        profits: n,
        stock: null,
      });
      void qc.invalidateQueries();
      toast.success(`Lucro atualizado em ${n} venda(s).`);
      return;
    }
    if (missingNote.length) {
      toast.error("Escreva a nota de revisão das vendas marcadas para revisar.");
      return;
    }
    setSaving(true);
    const list = toSend.map((r) => r.s);
    const { data, error } = await supabase.rpc("sale_history_import", {
      _store_id: store.id,
      _file: {
        name: read.file.name,
        sha256: read.sha256,
        kind: "pdf",
        sales_in_file: sales.length,
        sheet_total: (sum(rows, (s) => s.netCents) / 100).toFixed(2),
      },
      _sales: list.map((s) =>
        salePayload(
          s,
          (notes[s.key] ?? "").trim() ||
            (applyStock && preview?.get(s.key)?.imeis_in_stock.length
              ? "Aparelho no estoque do Gestão MLI: baixa automática na importação"
              : null),
        ),
      ),
      _client_token: token,
    });
    setSaving(false);
    if (error) {
      toast.error(`${error.message} Nada foi gravado; você pode tentar de novo.`);
      return;
    }
    const d = data as {
      imported: number;
      duplicates: number;
      skipped: number;
      imported_total: number;
      replayed: boolean;
      results?: Array<{ index: number; status: string; id?: string }>;
    };
    const statuses = new Map<string, string>();
    for (const r of d.results ?? []) statuses.set(list[r.index]!.key, r.status);
    let stock: { devices: number; accessories: number; missing: string[] } | null = null;
    if (applyStock) {
      stock = { devices: 0, accessories: 0, missing: [] };
      for (const r of d.results ?? []) {
        if (r.status !== "importada" || !r.id) continue;
        const { data: a, error: e } = await supabase.rpc("historical_sale_apply_stock", { _id: r.id });
        if (e) { stock.missing.push(`Venda ${list[r.index]?.sourceId ?? ""}: ${e.message}`); continue; }
        const x = a as { devices: number; accessories: number; missing: string[] };
        stock.devices += x.devices;
        stock.accessories += x.accessories;
        stock.missing.push(...x.missing);
      }
    }
    const profits = await saveProfits();
    setResult({
      profits,
      stock,
      imported: d.imported,
      duplicates: d.duplicates,
      skipped: d.skipped,
      total: Number(d.imported_total),
      statuses,
      replayed: d.replayed,
    });
    setToken(crypto.randomUUID());
    void qc.invalidateQueries();
    toast.success(`${d.imported} venda(s) importada(s).`);
  }

  if (!perms.manageTeam)
    return (
      <p className="text-sm text-muted-foreground">
        Somente o proprietário ou quem gerencia a equipe importa vendas.
      </p>
    );

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <Link
        to="/app/vendas"
        className="inline-flex items-center text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="mr-1 h-4 w-4" />
        Vendas
      </Link>
      <div>
        <h1 className="text-2xl font-semibold">Importar vendas por PDF</h1>
        <p className="text-sm text-muted-foreground">
          As vendas entram no histórico na data original e aparecem no Dashboard. Não baixam
          estoque, não lançam no caixa nem em contas a receber e não geram notificações.
        </p>
      </div>

      <PdfReader
        allowed={(m) => m.role === "owner" || m["can_manage_team"] === true}
        onRead={onRead}
      />

      {read && (
        <section className="space-y-3 rounded-xl border bg-card p-5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
              Modelo do PDF
            </h2>
            <Select
              value={layout}
              onValueChange={(v) => {
                const l = v as SalesLayout;
                setLayout(l);
                setPreview(null);
                if (l !== "tabela") setSales(parseSalesReceipts(read.pages, l));
                else if (table)
                  setSales(
                    salesFromTable(
                      buildTable(
                        read.pages,
                        SALES_FIELDS.flatMap((f) => f.words),
                      ),
                      map,
                    ),
                  );
              }}
            >
              <SelectTrigger className="w-72">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="mp_recibo">Recibo A4 do Mercado Phone</SelectItem>
                <SelectItem value="mp_cupom">Cupom do Mercado Phone</SelectItem>
                <SelectItem value="tabela">Relatório em tabela (ajustar colunas)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {layout === "tabela" &&
            table &&
            (table.headers.length ? (
              <ColumnMapper
                headers={table.headers}
                fields={SALES_FIELDS}
                value={map}
                onChange={applyMapping}
                sample={table.rows.slice(0, 5).map((r) => r.cells)}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                Não encontrei o cabeçalho da tabela. Confira o texto lido nas páginas acima.
              </p>
            ))}
        </section>
      )}

      {sales.length > 0 && (
        <section className="space-y-3 rounded-xl border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
              Revisão
            </h2>
            <Button variant="outline" onClick={() => void check()} disabled={checking}>
              {checking && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Conferir duplicados no
              sistema
            </Button>
          </div>
          <dl className="grid gap-2 text-sm sm:grid-cols-4">
            <div className="rounded-lg border p-3">
              <dt className="text-xs text-muted-foreground">Vendas no PDF</dt>
              <dd className="font-semibold">
                {sales.length} · {sales.reduce((t, s) => t + s.items.length, 0)} itens
              </dd>
            </div>
            <div className="rounded-lg border p-3">
              <dt className="text-xs text-muted-foreground">Valor bruto / desconto</dt>
              <dd className="font-semibold">
                {formatCents(sum(rows, (s) => s.grossCents))} /{" "}
                {formatCents(sum(rows, (s) => s.discountCents))}
              </dd>
            </div>
            <div className="rounded-lg border p-3">
              <dt className="text-xs text-muted-foreground">Valor líquido do PDF</dt>
              <dd className="font-semibold">{formatCents(sum(rows, (s) => s.netCents))}</dd>
            </div>
            <div className="rounded-lg border p-3">
              <dt className="text-xs text-muted-foreground">Vai importar</dt>
              <dd className="font-semibold">
                {toSend.length} venda(s) · {formatCents(sum(toSend, (s) => s.netCents))}
              </dd>
            </div>
          </dl>
          {!preview && (
            <p className="text-xs text-muted-foreground">
              Clique em "Conferir duplicados no sistema" antes de importar.
            </p>
          )}
          {sales.some((s) => !s.costKnown) && (
            <p className="text-xs text-muted-foreground">
              Vendas sem custo no PDF entram sem lucro e margem (o sistema não estima esses
              valores).
            </p>
          )}

          <ul className="divide-y rounded-lg border">
            {rows.map(({ s, group, why }) => (
              <li key={s.key} className="p-3 text-sm">
                <div className="flex flex-wrap items-start gap-3">
                  <Checkbox
                    checked={!excluded.has(s.key)}
                    onCheckedChange={(v) =>
                      setExcluded((prev) => {
                        const n = new Set(prev);
                        if (v === true) n.delete(s.key);
                        else n.add(s.key);
                        return n;
                      })
                    }
                    aria-label="Incluir venda"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">
                      {s.sourceId ? `Venda ${s.sourceId}` : "Venda sem número"} ·{" "}
                      {s.soldOn ? formatDate(s.soldOn) : "sem data"} · {s.client || "sem cliente"}
                      <Badge variant="secondary" className={`ml-2 ${GROUP_CLASS[group]}`}>
                        {GROUP_LABEL[group]}
                      </Badge>
                      {result?.statuses.get(s.key) && (
                        <Badge className="ml-2">
                          {result.statuses.get(s.key) === "importada"
                            ? "Gravada"
                            : result.statuses.get(s.key) === "duplicada"
                              ? "Ignorada (duplicada)"
                              : "Não gravada (revisão)"}
                        </Badge>
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Pág. {s.pages.join(", ")} · {s.layout} · Vendedor: {s.seller || "—"} ·{" "}
                      {s.items.length} item(ns) · Bruto {formatCents(s.grossCents)} · Desconto{" "}
                      {formatCents(s.discountCents)} · Líquido {formatCents(s.netCents)}
                      {" · "}Custo:{" "}
                      {s.costKnown
                        ? formatCents(
                            s.items.reduce((t, i) => t + (i.unitCostCents ?? 0) * i.quantity, 0),
                          )
                        : "não informado"}
                      {s.profitCents != null ? ` · Lucro ${formatCents(s.profitCents)}` : ""}
                      {s.payments.length ? ` · ${paymentSummary(s.payments)}` : ""}
                    </p>
                    {why.length > 0 && (
                      <ul className="mt-1 list-disc pl-4 text-xs text-amber-800 dark:text-amber-300">
                        {why.map((w) => (
                          <li key={w}>{w.replace(/^•\s*/, "")}</li>
                        ))}
                      </ul>
                    )}
                    {s.notes.length > 0 && (
                      <ul className="mt-1 list-disc pl-4 text-xs text-muted-foreground">
                        {s.notes.map((w) => (
                          <li key={w}>{w.replace(/^•\s*/, "")}</li>
                        ))}
                      </ul>
                    )}
                    {group === "revisao" && (
                      <Input
                        className="mt-2 h-8"
                        placeholder="Nota de revisão (obrigatória para importar esta venda)"
                        value={notes[s.key] ?? ""}
                        onChange={(e) => setNotes({ ...notes, [s.key]: e.target.value })}
                      />
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setOpen(open === s.key ? null : s.key)}
                  >
                    {open === s.key ? "Fechar" : "Editar"}
                  </Button>
                </div>
                {open === s.key && <SaleEditor sale={s} onChange={(fn) => edit(s.key, fn)} />}
              </li>
            ))}
          </ul>

          <label className="flex items-start gap-2 rounded-lg border p-3 text-sm">
            <Checkbox checked={applyStock} onCheckedChange={(v) => setApplyStock(v === true)} className="mt-0.5" />
            <span>
              <span className="font-medium">Dar baixa no estoque e calcular o lucro</span>
              <span className="block text-xs text-muted-foreground">
                Os aparelhos (pelo IMEI ou código do Mercado Phone) e acessórios vendidos saem do estoque do Gestão MLI, e o
                lucro é calculado pelos custos cadastrados. Desmarque se o relatório de estoque foi importado depois destas
                vendas (o estoque já está sem esses itens).
              </span>
            </span>
          </label>
          <div className="flex flex-wrap items-center justify-end gap-3">
            {missingNote.length > 0 && (
              <span className="text-xs text-amber-800 dark:text-amber-300">
                {missingNote.length} venda(s) para revisar sem nota.
              </span>
            )}
            <Button
              size="lg"
              onClick={() => void confirm()}
              disabled={
                saving ||
                !preview ||
                (!toSend.length && !profitRows.length) ||
                missingNote.length > 0
              }
            >
              {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              {toSend.length
                ? `Importar ${toSend.length} venda(s)`
                : `Atualizar o lucro de ${profitRows.length} venda(s)`}
            </Button>
          </div>
        </section>
      )}

      {read && !sales.length && (
        <p className="rounded-lg border p-4 text-sm text-muted-foreground">
          Nenhuma venda encontrada. Confira o modelo do PDF e o ajuste de colunas acima.
        </p>
      )}

      {result && (
        <section role="status" className="rounded-xl border bg-card p-5 text-sm">
          <h2 className="font-semibold">
            Resultado{result.replayed ? " (esta importação já tinha sido gravada)" : ""}
          </h2>
          <p className="mt-1">
            {result.imported} venda(s) gravada(s) no histórico (
            {formatCents(Math.round(result.total * 100))}), {result.duplicates} ignorada(s) por já
            existirem, {result.skipped} não gravada(s) por precisarem de revisão.
            {result.profits > 0 &&
              ` Lucro do Mercado Phone atualizado em ${result.profits} venda(s).`}
          </p>
          {result.stock && (
            <div className="mt-2 rounded-lg border p-3">
              <p>
                Estoque: {result.stock.devices} aparelho(s) marcados como vendidos e {result.stock.accessories} unidade(s) de
                acessório(s) baixadas.
              </p>
              {result.stock.missing.length > 0 && (
                <ul className="mt-1 list-disc pl-4 text-xs text-amber-800 dark:text-amber-300">
                  {result.stock.missing.map((m, i) => (
                    <li key={i}>{m}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <p className="mt-1 text-muted-foreground">
            Reenviar o mesmo PDF não duplica: as vendas já gravadas aparecem como "Já importada".
          </p>
          <div className="mt-3 flex gap-2">
            <Button asChild variant="outline">
              <Link to="/app">Ver no Dashboard</Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/app/vendas">Ver em Vendas</Link>
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}

function SaleEditor({
  sale,
  onChange,
}: {
  sale: PdfSale;
  onChange: (fn: (s: PdfSale) => PdfSale) => void;
}) {
  const setItem = (idx: number, patch: Partial<PdfSale["items"][number]>) =>
    onChange((s) => ({
      ...s,
      items: s.items.map((it, i) => (i === idx ? { ...it, ...patch } : it)),
    }));
  const money = (v: string) => parseBRLToCents(v) ?? 0;
  return (
    <div className="mt-3 space-y-3 rounded-lg border bg-muted/30 p-3">
      <div className="grid gap-2 sm:grid-cols-4">
        <label className="space-y-1 text-xs">
          Nº da venda
          <Input
            className="h-8"
            value={sale.sourceId ?? ""}
            onChange={(e) =>
              onChange((s) => ({ ...s, sourceId: e.target.value.replace(/\D/g, "") || null }))
            }
          />
        </label>
        <label className="space-y-1 text-xs">
          Data
          <Input
            className="h-8"
            type="date"
            value={sale.soldOn ?? ""}
            onChange={(e) => onChange((s) => ({ ...s, soldOn: e.target.value || null }))}
          />
        </label>
        <label className="space-y-1 text-xs">
          Cliente
          <Input
            className="h-8"
            value={sale.client}
            onChange={(e) => onChange((s) => ({ ...s, client: e.target.value }))}
          />
        </label>
        <label className="space-y-1 text-xs">
          Vendedor
          <Input
            className="h-8"
            value={sale.seller}
            onChange={(e) => onChange((s) => ({ ...s, seller: e.target.value }))}
          />
        </label>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="p-1">Tipo</th>
              <th className="p-1">Descrição</th>
              <th className="p-1">IMEI</th>
              <th className="p-1">Qtd</th>
              <th className="p-1">Valor unit.</th>
              <th className="p-1">Desconto</th>
              <th className="p-1">Custo unit.</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sale.items.map((it, i) => (
              <tr key={i}>
                <td className="p-1">
                  <Select
                    value={it.kind}
                    onValueChange={(v) => setItem(i, { kind: v as "aparelho" | "produto" })}
                  >
                    <SelectTrigger className="h-8 w-28">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="aparelho">Aparelho</SelectItem>
                      <SelectItem value="produto">Produto</SelectItem>
                    </SelectContent>
                  </Select>
                </td>
                <td className="p-1">
                  <Input
                    className="h-8 min-w-64"
                    value={it.description}
                    onChange={(e) => setItem(i, { description: e.target.value })}
                  />
                </td>
                <td className="p-1">
                  <Input
                    className="h-8 w-40"
                    inputMode="numeric"
                    value={it.imei ?? ""}
                    onChange={(e) =>
                      setItem(i, { imei: e.target.value.replace(/\D/g, "") || null })
                    }
                  />
                </td>
                <td className="p-1">
                  <Input
                    className="h-8 w-16"
                    inputMode="numeric"
                    value={String(it.quantity)}
                    onChange={(e) =>
                      setItem(i, {
                        quantity: Math.max(1, Number(e.target.value.replace(/\D/g, "")) || 1),
                      })
                    }
                  />
                </td>
                <td className="p-1">
                  <Input
                    className="h-8 w-28"
                    inputMode="decimal"
                    defaultValue={centsToInput(it.unitCents)}
                    onBlur={(e) => setItem(i, { unitCents: money(e.target.value) })}
                  />
                </td>
                <td className="p-1">
                  <Input
                    className="h-8 w-24"
                    inputMode="decimal"
                    defaultValue={centsToInput(it.discountCents)}
                    onBlur={(e) => setItem(i, { discountCents: money(e.target.value) })}
                  />
                </td>
                <td className="p-1">
                  <Input
                    className="h-8 w-24"
                    inputMode="decimal"
                    defaultValue={it.unitCostCents == null ? "" : centsToInput(it.unitCostCents)}
                    onBlur={(e) =>
                      setItem(i, {
                        unitCostCents: e.target.value.trim() ? money(e.target.value) : null,
                      })
                    }
                  />
                </td>
                <td className="p-1">
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label="Remover item"
                    onClick={() =>
                      onChange((s) => ({ ...s, items: s.items.filter((_, j) => j !== i) }))
                    }
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
