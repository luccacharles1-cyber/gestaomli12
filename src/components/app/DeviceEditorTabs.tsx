import { useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, Loader2, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { removeDevicePhoto, uploadDevicePhotos } from "@/lib/device-photos";
import { STATUS_LABEL } from "@/lib/devices";
import { formatDateTime } from "@/lib/format";
import { signedUrls } from "@/lib/storage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const NoRows = ({ children }: { children: ReactNode }) => <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">{children}</p>;

/** Quem fez: e-mail do membro da loja; sem usuário, foi uma rotina do sistema. */
async function memberEmails(storeId: string) {
  const { data } = await supabase.from("store_members").select("user_id, email").eq("store_id", storeId);
  return (id: string | null) => (id ? (data?.find((m) => m.user_id === id)?.email ?? "Usuário removido") : "Sistema");
}

/** Anexos = fotos do aparelho. São enviadas e excluídas na hora, sem esperar o Salvar. */
export function DevicePhotosTab({ deviceId, name }: { deviceId: string; name: string }) {
  const { store } = useStore();
  const qc = useQueryClient();
  const files = useRef<HTMLInputElement>(null), camera = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const { data, isPending, error } = useQuery({
    queryKey: ["device-photos-edit", deviceId],
    queryFn: async () => {
      const { data, error } = await supabase.from("device_photos").select("id, path, position").eq("device_id", deviceId).order("position").order("created_at");
      if (error) throw error;
      const urls = await signedUrls(data.map((p) => p.path));
      return data.map((p) => ({ ...p, url: urls[p.path] }));
    },
  });
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try { await work(); } catch (e) { toast.error(e instanceof Error ? e.message : "Não foi possível alterar as fotos."); }
    finally {
      setBusy(false);
      for (const key of [["device-photos-edit", deviceId], ["device", deviceId], ["devices"]]) void qc.invalidateQueries({ queryKey: key });
    }
  }
  const send = (list: FileList | null) => {
    const picked = Array.from(list ?? []);
    if (picked.length) void run(async () => {
      const { sent, refused } = await uploadDevicePhotos(store.id, deviceId, picked, (data?.at(-1)?.position ?? -1) + 1);
      refused.forEach((m) => toast.error(m));
      if (sent) toast.success(sent === 1 ? "Foto enviada." : `${sent} fotos enviadas.`);
    });
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-end gap-2">
        <input ref={files} type="file" accept="image/*" multiple className="hidden" aria-label="Enviar anexo" onChange={(e) => { send(e.target.files); e.target.value = ""; }} />
        <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" aria-label="Tirar foto" onChange={(e) => { send(e.target.files); e.target.value = ""; }} />
        <Button type="button" variant="outline" disabled={busy || isPending} onClick={() => files.current?.click()}>{busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Upload className="mr-1 h-4 w-4" />}Enviar anexo</Button>
        <Button type="button" variant="outline" disabled={busy || isPending} onClick={() => camera.current?.click()}><Camera className="mr-1 h-4 w-4" />Tirar foto</Button>
      </div>
      {isPending ? <p className="text-sm text-muted-foreground">Carregando…</p> : error ? <p className="text-sm text-destructive">Não foi possível carregar as fotos.</p> : !data.length ? <NoRows>Nenhuma foto deste aparelho.</NoRows> : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">{data.map((p, i) => (
          <li key={p.id} className="relative aspect-square overflow-hidden rounded-lg border bg-muted">
            <img src={p.url} alt={`${name}, foto ${i + 1}`} className="h-full w-full object-contain" />
            <Button type="button" variant="outline" size="icon" disabled={busy} aria-label={`Excluir foto ${i + 1}`} className="absolute right-1 top-1 h-8 w-8 text-destructive"
              onClick={() => { if (window.confirm("Excluir esta foto?")) void run(() => removeDevicePhoto(p)); }}><Trash2 className="h-4 w-4" /></Button>
          </li>
        ))}</ul>
      )}
    </div>
  );
}

function Rows({ head, rows }: { head: string[]; rows: Array<{ id: string; cells: ReactNode[] }> }) {
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <table className="w-full text-sm">
        <thead><tr className="border-b text-left text-xs text-muted-foreground">{head.map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id} className="border-b last:border-0">{r.cells.map((c, i) => <td key={i} className="px-3 py-2">{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export function DeviceMovements({ deviceId }: { deviceId: string }) {
  const { store } = useStore();
  const { data, isPending, error } = useQuery({
    queryKey: ["device-movements", store.id, deviceId],
    queryFn: async () => {
      const [res, who] = await Promise.all([supabase.from("device_movements").select("*").eq("device_id", deviceId).order("created_at", { ascending: false }), memberEmails(store.id)]);
      if (res.error) throw res.error;
      return res.data.map((m) => ({ ...m, who: who(m.created_by) }));
    },
  });
  if (isPending) return <p className="text-sm text-muted-foreground">Carregando…</p>;
  if (error) return <p className="text-sm text-destructive">Não foi possível carregar a movimentação.</p>;
  if (!data.length) return <NoRows>Nenhuma movimentação registrada.</NoRows>;
  return <Rows head={["Data", "De", "Para", "Usuário", "Observação"]} rows={data.map((m) => ({ id: m.id, cells: [formatDateTime(m.created_at), m.from_status ? STATUS_LABEL[m.from_status] : "—", <Badge key="s" variant="secondary">{STATUS_LABEL[m.to_status]}</Badge>, m.who, m.note ?? "—"] }))} />;
}

const ACTION: Record<string, string> = { insert: "Criar", update: "Alterar", delete: "Excluir" };
/** Auditoria do cadastro e dos custos; o banco só mostra ao proprietário. */
export function DeviceAudit({ deviceId }: { deviceId: string }) {
  const { store } = useStore();
  const { data, isPending, error } = useQuery({
    queryKey: ["device-audit", store.id, deviceId],
    queryFn: async () => {
      const [res, who] = await Promise.all([supabase.from("audit_log").select("*").eq("store_id", store.id).eq("entity_id", deviceId).order("created_at", { ascending: false }).limit(100), memberEmails(store.id)]);
      if (res.error) throw res.error;
      return res.data.map((a) => ({ ...a, who: who(a.actor) }));
    },
  });
  if (isPending) return <p className="text-sm text-muted-foreground">Carregando…</p>;
  if (error) return <p className="text-sm text-destructive">Não foi possível carregar o histórico.</p>;
  if (!data.length) return <NoRows>Nenhuma alteração registrada.</NoRows>;
  return <Rows head={["Data", "Ação", "Responsável", "Onde"]} rows={data.map((a) => ({ id: a.id, cells: [formatDateTime(a.created_at), <Badge key="a" variant="secondary">{ACTION[a.action] ?? a.action}</Badge>, a.who, a.entity === "device_costs" ? "Custos" : "Cadastro"] }))} />;
}
