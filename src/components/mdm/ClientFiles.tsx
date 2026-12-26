import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { FileText, Loader2, Trash2, Upload, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { todayISO } from "@/lib/format";
import { attachClientFile, deleteClientFile, openClientFile } from "@/lib/mdm-files.functions";
import {
  CLIENT_FILES_BUCKET,
  clientFilePath,
  fileError,
  fileSlots,
  slotKey,
  type ClientFile,
  type FileSlot,
} from "@/lib/mdm-files";
import { day, rpc } from "./shared";

export type DraftFile = { id: string; slot: FileSlot; file: File };

/** Envia direto ao bucket privado e registra no servidor (que confere permissão, tipo e tamanho). */
export function useUploadClientFile() {
  const attach = useServerFn(attachClientFile);
  return async (storeId: string, clientId: string, d: DraftFile) => {
    const path = clientFilePath(storeId, clientId, crypto.randomUUID(), d.file.type);
    const up = await supabase.storage
      .from(CLIENT_FILES_BUCKET)
      .upload(path, d.file, { contentType: d.file.type });
    if (up.error)
      throw new Error(
        `${d.file.name}: não foi possível enviar. Confira a conexão e a sua permissão.`,
      );
    await attach({
      data: { path, kind: d.slot.kind, month: d.slot.month, filename: d.file.name.slice(0, 200) },
    });
  };
}

function pick(files: FileList | null, slot: FileSlot): DraftFile[] {
  const ok: DraftFile[] = [];
  for (const file of Array.from(files ?? [])) {
    const e = fileError(file, slot);
    if (e) toast.error(e);
    else ok.push({ id: crypto.randomUUID(), slot, file });
  }
  return ok;
}

function SlotRow({
  slot,
  disabled,
  busy,
  onPick,
  children,
}: {
  slot: FileSlot;
  disabled?: boolean;
  busy?: boolean;
  onPick?: ((d: DraftFile[]) => void) | undefined;
  children?: ReactNode;
}) {
  return (
    <li className="rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">{slot.label}</p>
          <p className="text-xs text-muted-foreground">{slot.hint}</p>
        </div>
        {onPick && (
          <Button asChild size="sm" variant="outline">
            <label
              className={
                disabled
                  ? "pointer-events-none opacity-50"
                  : "cursor-pointer focus-within:ring-2 focus-within:ring-ring"
              }
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              {busy ? "Enviando…" : "Adicionar"}
              <input
                type="file"
                multiple
                className="sr-only"
                aria-label={`Adicionar: ${slot.label}`}
                accept={slot.accept}
                disabled={disabled}
                onChange={(e) => {
                  const d = pick(e.target.files, slot);
                  e.target.value = "";
                  if (d.length) onPick(d);
                }}
              />
            </label>
          </Button>
        )}
      </div>
      {children}
    </li>
  );
}

/** No cadastro: os arquivos ficam só no aparelho até o cadastro ser salvo. */
export function DraftDocuments({
  value,
  onChange,
}: {
  value: DraftFile[];
  onChange: (d: DraftFile[]) => void;
}) {
  return (
    <fieldset className="space-y-2 rounded-lg border p-3">
      <legend className="px-1 text-xs font-medium">Documentos do cliente (opcional)</legend>
      <ul className="space-y-2">
        {fileSlots(todayISO()).map((s) => {
          const mine = value.filter((d) => d.slot.key === s.key);
          return (
            <SlotRow key={s.key} slot={s} onPick={(d) => onChange([...value, ...d])}>
              {mine.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {mine.map((d) => (
                    <li key={d.id} className="flex items-center gap-2 text-xs">
                      <FileText className="h-3.5 w-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{d.file.name}</span>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        aria-label={`Tirar ${d.file.name}`}
                        onClick={() => onChange(value.filter((x) => x.id !== d.id))}
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </SlotRow>
          );
        })}
      </ul>
      <p className="text-xs text-muted-foreground">
        Fotos ou PDF de até 10 MB cada. Os arquivos são enviados ao salvar o cadastro e só abrem
        para quem tem permissão de ver dados completos; cada abertura fica registrada.
      </p>
    </fieldset>
  );
}

/** Na ficha do cliente: ver, adicionar e excluir. */
export function ClientDocuments({
  storeId,
  clientId,
  canEdit,
  full,
}: {
  storeId: string;
  clientId: string;
  canEdit: boolean;
  full: boolean;
}) {
  const qc = useQueryClient();
  const upload = useUploadClientFile();
  const openFn = useServerFn(openClientFile);
  const deleteFn = useServerFn(deleteClientFile);
  const {
    data = [],
    isLoading,
    error,
  } = useQuery({
    queryKey: ["mdm-client-files", clientId],
    queryFn: () => rpc<ClientFile[]>("mdm_client_files_list", { _client_id: clientId }),
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [view, setView] = useState<{ url: string; mime: string; title: string } | null>(null);
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["mdm-client-files", clientId] }),
      qc.invalidateQueries({ queryKey: ["mdm-client", clientId] }),
    ]);

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
      await refresh();
    }
  }
  if (isLoading) return <p className="text-muted-foreground">Carregando…</p>;
  if (error) return <p className="text-destructive">{(error as Error).message}</p>;
  return (
    <>
      <ul className="space-y-2">
        {fileSlots(todayISO(), data).map((s) => (
          <SlotRow
            key={s.key}
            slot={s}
            disabled={busy !== null}
            busy={busy === s.key}
            onPick={
              canEdit
                ? (d) =>
                    void run(s.key, async () => {
                      for (const x of d) await upload(storeId, clientId, x);
                      toast.success("Documento enviado.");
                    })
                : undefined
            }
          >
            <ul className="mt-2 space-y-1">
              {data
                .filter((f) => slotKey(f) === s.key)
                .map((f) => (
                  <li key={f.id} className="flex items-center gap-2 text-xs">
                    <FileText className="h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">
                      {f.filename} · {day(f.created_at)}
                    </span>
                    {full && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy !== null}
                        onClick={() =>
                          void run(f.id, async () => {
                            const r = await openFn({ data: { id: f.id } });
                            setView({ ...r, title: s.label });
                          })
                        }
                      >
                        Abrir
                      </Button>
                    )}
                    {full && canEdit && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8 text-destructive"
                        disabled={busy !== null}
                        aria-label={`Excluir ${f.filename}`}
                        onClick={() => {
                          if (
                            window.confirm(
                              `Excluir "${f.filename}" (${s.label})? O arquivo é apagado e não pode ser recuperado.`,
                            )
                          )
                            void run(f.id, async () => {
                              await deleteFn({ data: { id: f.id } });
                              toast.success("Documento excluído.");
                            });
                        }}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </li>
                ))}
              {!data.some((f) => slotKey(f) === s.key) && (
                <li className="text-xs text-muted-foreground">Nenhum arquivo.</li>
              )}
            </ul>
          </SlotRow>
        ))}
      </ul>
      {!full && data.length > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          Sua permissão não inclui abrir os documentos do cliente.
        </p>
      )}
      {view && (
        <Dialog open onOpenChange={(o) => !o && setView(null)}>
          <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{view.title}</DialogTitle>
            </DialogHeader>
            {view.mime === "application/pdf" ? (
              <Button asChild>
                <a href={view.url} target="_blank" rel="noopener noreferrer">
                  Abrir PDF em nova aba
                </a>
              </Button>
            ) : (
              <img
                src={view.url}
                alt={view.title}
                className="mx-auto max-h-[75vh] w-auto rounded-lg"
              />
            )}
            <p className="text-xs text-muted-foreground">
              Link temporário (2 minutos). Esta abertura ficou registrada no histórico do cliente.
            </p>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
