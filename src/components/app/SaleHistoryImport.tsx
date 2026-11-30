import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, FileSpreadsheet, TriangleAlert, Undo2, Upload } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { formatCents } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/format";
import {
  classifyHistorySales, groupHistorySales, historyPayload, parseHistorySheet,
  type ClassifiedSale, type PreviewResult,
} from "@/lib/sale-history";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type Preview = {
  fileName: string;
  sha256: string;
  sheetTotalCents: number | null;
  sales: ClassifiedSale[];
  lines: Array<{ line: number; reason: string; kind: "ilegível" | "ignorada" }>;
  token: string;
};
type ImportResult = { imported: number; duplicates: number; skipped: number; imported_total: number | string };

async function sha256Hex(buf: ArrayBuffer) {
  const d = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const reviewNote = (s: ClassifiedSale) => `Importada após revisão: ${s.reasons.join(" ")}`.slice(0, 1000);

/** Botão "Importar vendas" da aba Vendas: histórico a partir do XLS exportado pelo Mercado Phone. */
export function SaleHistoryImport() {
  const { store, perms } = useStore();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [undoId, setUndoId] = useState<string | null>(null);

  const history = useQuery({
    queryKey: ["sale-history-imports", store.id],
    enabled: open && perms.manageTeam,
    queryFn: async () => {
      const { data, error } = await supabase.from("sale_history_imports")
        .select("id, file_name, created_at, imported, duplicates, skipped, imported_total, undone_at")
        .eq("store_id", store.id).order("created_at", { ascending: false }).limit(5);
      if (error) throw error;
      return data ?? [];
    },
  });

  const groups = useMemo(() => {
    const s = preview?.sales ?? [];
    return { pronta: s.filter((x) => x.group === "pronta"), revisao: s.filter((x) => x.group === "revisao"), duplicada: s.filter((x) => x.group === "duplicada") };
  }, [preview]);
  const toImport = useMemo(() => [...groups.pronta, ...groups.revisao.filter((s) => accepted.has(s.key))], [groups, accepted]);
  const toImportCents = toImport.reduce((a, s) => a + s.totalCents, 0);
  const fileCents = (preview?.sales ?? []).reduce((a, s) => a + s.totalCents, 0);

  if (!perms.manageTeam) return null;

  const reset = () => { setPreview(null); setAccepted(new Set()); setResult(null); setError(null); };

  async function onFile(file: File | undefined) {
    if (!file) return;
    reset();
    setBusy(true);
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error("Arquivo maior que 10 MB. Exporte um período menor.");
      const buf = await file.arrayBuffer();
      const XLSX = await import("xlsx");
      const wb = XLSX.read(buf, { type: "array", raw: true, dense: true });
      const ws = wb.Sheets[wb.SheetNames[0] ?? ""];
      if (!ws) throw new Error("A planilha está vazia.");
      const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: false });
      const parsed = parseHistorySheet(rows);
      if (!parsed.ok) throw new Error(parsed.error);
      const sales = groupHistorySales(parsed.lines);
      if (!sales.length) throw new Error("Nenhuma venda concluída encontrada na planilha.");
      const { data, error } = await supabase.rpc("sale_history_preview", { _store_id: store.id, _sales: sales.map((s) => historyPayload(s)) });
      if (error) throw new Error(error.message);
      setPreview({
        fileName: file.name, sha256: await sha256Hex(buf), sheetTotalCents: parsed.sheetTotalCents,
        sales: classifyHistorySales(sales, (data ?? []) as unknown as PreviewResult[]),
        lines: [...parsed.invalid.map((l) => ({ ...l, kind: "ilegível" as const })), ...parsed.ignored.map((l) => ({ ...l, kind: "ignorada" as const }))].sort((a, b) => a.line - b.line),
        token: crypto.randomUUID(),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível ler a planilha.");
    } finally {
      setBusy(false);
    }
  }

  async function runImport() {
    if (!preview || !toImport.length) return;
    setBusy(true);
    try {
      const payload = toImport.map((s) => historyPayload(s, s.group === "revisao" ? reviewNote(s) : null));
      const { data, error } = await supabase.rpc("sale_history_import", {
        _store_id: store.id,
        _file: { name: preview.fileName, sha256: preview.sha256, sheet_total: preview.sheetTotalCents != null ? (preview.sheetTotalCents / 100).toFixed(2) : null, sales_in_file: preview.sales.length },
        _sales: payload,
        _client_token: preview.token,
      });
      if (error) throw new Error(error.message);
      setResult(data as unknown as ImportResult);
      setPreview(null);
      toast.success("Histórico importado.");
      await Promise.all(["historical-sales", "dashboard", "sales-report", "sale-history-imports"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Não foi possível importar.");
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  async function undo() {
    if (!undoId) return;
    const { data, error } = await supabase.rpc("sale_history_undo", { _import_id: undoId });
    setUndoId(null);
    if (error) { toast.error(error.message); return; }
    toast.success(`${data ?? 0} venda(s) do histórico removida(s).`);
    await Promise.all(["historical-sales", "dashboard", "sales-report", "sale-history-imports"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
      <DialogTrigger asChild>
        <Button variant="outline"><Upload className="mr-1 h-4 w-4" />Importar vendas</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Importar vendas do Mercado Phone</DialogTitle>
          <DialogDescription>
            Histórico a partir do XLS exportado pelo Mercado Phone. As vendas importadas aparecem em Vendas, no Início e nos Relatórios com a origem “Mercado Phone”. Estoque, caixa, contas a receber e comissões não mudam.
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <div className="space-y-3 rounded-xl border bg-card p-4">
            <p className="flex items-center gap-2 font-semibold"><CheckCircle2 className="h-5 w-5 text-success" />{result.imported} venda(s) importada(s) · {formatCents(Math.round(Number(result.imported_total) * 100))}</p>
            <p className="text-sm text-muted-foreground">{result.duplicates} duplicada(s) não gravada(s) · {result.skipped} deixada(s) de fora</p>
            <Button variant="outline" onClick={reset}>Importar outro arquivo</Button>
          </div>
        ) : !preview ? (
          <div className="space-y-4">
            <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed bg-card p-8 text-center">
              <FileSpreadsheet className="h-8 w-8 text-muted-foreground" />
              <span className="font-medium">{busy ? "Lendo a planilha…" : "Escolher arquivo XLS"}</span>
              <span className="text-xs text-muted-foreground">Formato exportado pelo Mercado Phone (Cliente, Data Venda, Aparelho, IMEI, Valor…). Nada é gravado antes da sua confirmação.</span>
              <input type="file" accept=".xls,.xlsx,application/vnd.ms-excel" className="sr-only" disabled={busy} onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ""; }} />
            </label>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            {!!history.data?.length && (
              <div>
                <p className="mb-2 text-sm font-semibold">Importações anteriores</p>
                <ul className="space-y-2">
                  {history.data.map((h) => (
                    <li key={h.id} className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 text-sm">
                      <span className="min-w-0 flex-1 truncate">{h.file_name} · {formatDateTime(h.created_at)}</span>
                      <span className="text-muted-foreground">{h.imported} venda(s) · {formatCents(Math.round(Number(h.imported_total) * 100))}</span>
                      {h.undone_at ? <Badge variant="secondary">Desfeita</Badge> : h.imported > 0 && (
                        <Button size="sm" variant="ghost" onClick={() => setUndoId(h.id)}><Undo2 className="mr-1 h-4 w-4" />Desfazer</Button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Stat label="Vendas na planilha" value={String(preview.sales.length)} />
              <Stat label="Prontas" value={String(groups.pronta.length)} />
              <Stat label="Para revisar" value={String(groups.revisao.length)} />
              <Stat label="Duplicadas" value={String(groups.duplicada.length)} />
            </div>
            <p className="text-sm">
              Soma das vendas: <strong>{formatCents(fileCents)}</strong>
              {preview.sheetTotalCents != null && (preview.sheetTotalCents === fileCents
                ? <span className="text-success"> · confere com o total da planilha</span>
                : <span className="text-warning-foreground"> · total da planilha: {formatCents(preview.sheetTotalCents)} (diferença de {formatCents(preview.sheetTotalCents - fileCents)}; veja as linhas não lidas)</span>)}
            </p>
            <Tabs defaultValue={groups.revisao.length ? "revisao" : "pronta"}>
              <TabsList className="flex h-auto flex-wrap justify-start">
                <TabsTrigger value="pronta">Prontas ({groups.pronta.length})</TabsTrigger>
                <TabsTrigger value="revisao">Revisão ({groups.revisao.length})</TabsTrigger>
                <TabsTrigger value="duplicada">Duplicadas ({groups.duplicada.length})</TabsTrigger>
                {!!preview.lines.length && <TabsTrigger value="linhas">Linhas não importadas ({preview.lines.length})</TabsTrigger>}
              </TabsList>
              <TabsContent value="pronta"><SaleList sales={groups.pronta} /></TabsContent>
              <TabsContent value="revisao">
                {!!groups.revisao.length && <p className="mb-2 text-xs text-muted-foreground">Marque só as vendas que você conferiu. As desmarcadas ficam de fora; dá para importá-las depois enviando o mesmo arquivo.</p>}
                <SaleList sales={groups.revisao} accepted={accepted} onToggle={(k, v) => setAccepted((prev) => { const n = new Set(prev); if (v) n.add(k); else n.delete(k); return n; })} />
              </TabsContent>
              <TabsContent value="duplicada"><SaleList sales={groups.duplicada} /></TabsContent>
              <TabsContent value="linhas">
                <ul className="space-y-1 text-sm">{preview.lines.map((l) => <li key={l.line}>Linha {l.line} · {l.kind}: {l.reason}</li>)}</ul>
              </TabsContent>
            </Tabs>
            <DialogFooter className="gap-2 sm:justify-between">
              <Button variant="ghost" onClick={reset} disabled={busy}>Trocar arquivo</Button>
              <Button onClick={() => setConfirming(true)} disabled={busy || !toImport.length}>Importar {toImport.length} venda(s)</Button>
            </DialogFooter>
          </div>
        )}

        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Gravar {toImport.length} venda(s) no histórico?</AlertDialogTitle>
              <AlertDialogDescription>
                Total de {formatCents(toImportCents)}, origem Mercado Phone. Elas entram em Vendas, no Início e nos Relatórios. Estoque, caixa, contas a receber e comissões não mudam.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>Voltar</AlertDialogCancel>
              <AlertDialogAction disabled={busy} onClick={(e) => { e.preventDefault(); void runImport(); }}>{busy ? "Gravando…" : "Confirmar importação"}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog open={!!undoId} onOpenChange={(v) => !v && setUndoId(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Desfazer esta importação?</AlertDialogTitle>
              <AlertDialogDescription>As vendas históricas deste arquivo saem de Vendas, do Início e dos Relatórios. Nada mais no sistema é alterado.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Voltar</AlertDialogCancel>
              <AlertDialogAction onClick={() => void undo()}>Desfazer</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="font-display text-lg font-semibold">{value}</p>
    </div>
  );
}

function SaleList({ sales, accepted, onToggle }: { sales: ClassifiedSale[]; accepted?: Set<string>; onToggle?: (key: string, value: boolean) => void }) {
  if (!sales.length) return <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma venda nesta lista.</p>;
  return (
    <ul className="max-h-[45vh] space-y-2 overflow-y-auto pr-1">
      {sales.map((s) => {
        const devices = s.items.filter((i) => i.kind === "aparelho");
        const products = s.items.filter((i) => i.kind === "produto").reduce((a, i) => a + i.quantity, 0);
        return (
          <li key={s.key} className="rounded-lg border bg-card p-3 text-sm">
            <div className="flex flex-wrap items-start gap-2">
              {onToggle && (
                <Checkbox className="mt-0.5" checked={accepted?.has(s.key) ?? false} onCheckedChange={(v) => onToggle(s.key, v === true)} aria-label={`Importar a venda de ${s.client} mesmo assim`} />
              )}
              <div className="min-w-[60%] flex-1">
                <p className="break-words font-medium">{s.client}</p>
                <p className="text-xs text-muted-foreground">
                  {formatDate(s.soldOn)}{s.seller ? ` · ${s.seller}` : ""} · linhas {s.lines.join(", ")}
                </p>
                <p className="mt-1 text-xs">
                  {devices.map((d) => `${d.description}${d.imei ? ` (IMEI final ${d.imei.slice(-4)})` : ""}`).join(" · ")}
                  {products > 0 && `${devices.length ? " · " : ""}${products} produto(s)`}
                </p>
              </div>
              <Badge variant="outline" className="text-[10px]">Mercado Phone</Badge>
              <p className="font-display font-semibold">{formatCents(s.totalCents)}</p>
            </div>
            {s.duplicateReason && <p className="mt-2 text-xs text-muted-foreground">{s.duplicateReason}</p>}
            {s.group !== "duplicada" && s.reasons.map((r) => <p key={r} className="mt-2 flex items-start gap-1 text-xs text-warning-foreground"><TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />{r}</p>)}
            {s.notes.length > 0 && <p className="mt-1 text-[11px] text-muted-foreground">{s.notes.join(" ")}</p>}
            {s.linkedClient && <p className="mt-1 text-[11px] text-muted-foreground">Será ligada ao cliente cadastrado com este telefone.</p>}
          </li>
        );
      })}
    </ul>
  );
}
