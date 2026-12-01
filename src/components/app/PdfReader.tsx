import { useState } from "react";
import { toast } from "sonner";
import { FileText, Loader2, ScanText } from "lucide-react";
import { useStore } from "@/lib/store-context";
import { pageQuality, type PdfPage } from "@/lib/pdf-import";
import type { ExtractProgress } from "@/lib/pdf-text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type ReadPdf = { file: File; sha256: string; pages: PdfPage[] };

/**
 * Passos 1 e 2: escolher a loja e o PDF, e ler o arquivo no próprio navegador (texto do PDF; OCR local nas
 * páginas escaneadas). Mostra a qualidade de cada página e o texto lido, e permite reler uma página por OCR.
 */
export function PdfReader({
  allowed,
  onRead,
}: {
  allowed: (m: { role: string } & Record<string, unknown>) => boolean;
  onRead: (r: ReadPdf) => void;
}) {
  const { store, stores, selectStore } = useStore();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<ExtractProgress | null>(null);
  const [result, setResult] = useState<ReadPdf | null>(null);
  const [showPage, setShowPage] = useState<number | null>(null);
  const options = stores.filter((s) =>
    allowed(s.member as unknown as { role: string } & Record<string, unknown>),
  );

  async function read(f: File, forceOcrPages: number[] = []) {
    setBusy({ page: 0, pages: 0, step: "texto" });
    try {
      const { extractPdf, sha256File } = await import("@/lib/pdf-text");
      const [sha256, pages] = await Promise.all([
        sha256File(f),
        extractPdf(f, setBusy, { forceOcrPages }),
      ]);
      const r = { file: f, sha256, pages };
      setResult(r);
      onRead(r);
    } catch (e) {
      toast.error(
        e instanceof Error
          ? `Não foi possível ler o PDF: ${e.message}`
          : "Não foi possível ler o PDF.",
      );
    } finally {
      setBusy(null);
    }
  }

  const bad = (result?.pages ?? []).map((p) => ({ p, q: pageQuality(p) })).filter((x) => !x.q.ok);
  return (
    <section className="space-y-4 rounded-xl border bg-card p-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label>Loja</Label>
          <Select value={store.id} onValueChange={(v) => selectStore(v)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((s) => (
                <SelectItem key={s.store.id} value={s.store.id}>
                  {s.store.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pdf-file">Arquivo PDF</Label>
          <Input
            id="pdf-file"
            type="file"
            accept="application/pdf,.pdf"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setFile(f);
              setResult(null);
            }}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={!file || !!busy} onClick={() => file && void read(file)}>
          {busy ? (
            <Loader2 className="mr-1 h-4 w-4 animate-spin" />
          ) : (
            <FileText className="mr-1 h-4 w-4" />
          )}
          Ler o PDF
        </Button>
        {busy && (
          <span className="text-sm text-muted-foreground">
            {busy.pages
              ? `Página ${busy.page} de ${busy.pages}${busy.step === "ocr" ? " (OCR, pode levar alguns segundos)" : ""}…`
              : "Abrindo o arquivo…"}
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        O arquivo é lido no seu navegador. Páginas escaneadas passam por OCR local, sem serviço pago
        e sem enviar o PDF para fora.
      </p>

      {result && (
        <div className="space-y-2 text-sm">
          <p>
            {result.pages.length} página(s) lida(s) de{" "}
            <span className="font-medium">{result.file.name}</span>.
          </p>
          {bad.length > 0 && (
            <div role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
              <p className="font-medium">Páginas com leitura insuficiente</p>
              <ul className="mt-1 list-disc pl-4">
                {bad.map(({ p, q }) => (
                  <li key={p.page}>
                    Página {p.page}: {q.reason}
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs">
                Confira e corrija os campos dessas páginas na prévia antes de importar.
              </p>
            </div>
          )}
          <div className="flex flex-wrap gap-1">
            {result.pages.map((p) => (
              <Button
                key={p.page}
                size="sm"
                variant={showPage === p.page ? "default" : "outline"}
                onClick={() => setShowPage(showPage === p.page ? null : p.page)}
              >
                Pág. {p.page}
                {p.source === "ocr" && (
                  <Badge variant="secondary" className="ml-1">
                    OCR {Math.round(p.confidence ?? 0)}%
                  </Badge>
                )}
              </Button>
            ))}
          </div>
          {showPage != null && (
            <div className="space-y-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">Texto lido na página {showPage}</p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() => void read(result.file, [showPage])}
                >
                  <ScanText className="mr-1 h-4 w-4" />
                  Reler esta página por OCR
                </Button>
              </div>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap text-xs">
                {result.pages
                  .find((p) => p.page === showPage)
                  ?.lines.map((l) => l.text)
                  .join("\n")}
              </pre>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** Ajuste de colunas: qual coluna do PDF vira qual campo. */
export function ColumnMapper<F extends string>({
  headers,
  fields,
  value,
  onChange,
  sample,
}: {
  headers: string[];
  fields: Array<{ field: F; label: string }>;
  value: Partial<Record<F, number>>;
  onChange: (v: Partial<Record<F, number>>) => void;
  sample: string[][];
}) {
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {fields.map((f) => (
          <div key={f.field} className="space-y-1">
            <Label className="text-xs">{f.label}</Label>
            <Select
              value={value[f.field] != null ? String(value[f.field]) : "none"}
              onValueChange={(v) =>
                onChange({ ...value, [f.field]: v === "none" ? undefined : Number(v) })
              }
            >
              <SelectTrigger className="h-8">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">— não usar —</SelectItem>
                {headers.map((h, i) => (
                  <SelectItem key={i} value={String(i)}>
                    Coluna {i + 1}: {h || "(sem título)"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ))}
      </div>
      {sample.length > 0 && (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-xs">
            <thead className="bg-muted/50">
              <tr>
                {headers.map((h, i) => (
                  <th key={i} className="p-2 text-left">
                    {i + 1}. {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {sample.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => (
                    <td key={j} className="p-2 align-top">
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
