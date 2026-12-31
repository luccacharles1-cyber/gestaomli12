import { useCallback, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { stockCode } from "@/lib/stock-view";
import { DeviceForm } from "@/components/app/DeviceForm";
import { EditorDialog } from "@/components/app/ProductEditor";

/** Janela "Editar aparelho" (lápis da lista e botão da ficha). Duplicar abre um cadastro novo já preenchido. */
export function DeviceEditor({ deviceId, onClose }: { deviceId: string; onClose: () => void }) {
  const { store, perms } = useStore();
  const qc = useQueryClient();
  const [copy, setCopy] = useState(false);
  const dirty = useRef(false);
  const onDirty = useCallback((d: boolean) => { dirty.current = d; }, []);
  const discard = () => !dirty.current || window.confirm("Sair sem salvar as alterações?");
  const close = () => { if (discard()) onClose(); };
  const { data, isPending } = useQuery({
    queryKey: ["device-edit", store.id, deviceId, perms.viewCosts],
    // Sempre os dados de agora: o formulário copia os valores ao abrir.
    gcTime: 0, staleTime: Infinity, refetchOnWindowFocus: false,
    queryFn: async () => {
      const [d, c] = await Promise.all([
        supabase.from("devices").select("*").eq("id", deviceId).eq("store_id", store.id).maybeSingle(),
        perms.viewCosts ? supabase.from("device_costs").select("*").eq("device_id", deviceId).maybeSingle() : Promise.resolve({ data: null, error: null }),
      ]);
      if (d.error) throw d.error;
      if (c.error) throw c.error;
      return { device: d.data, costs: c.data };
    },
  });
  function saved() {
    for (const key of ["device", "devices", "device-movements", "device-audit", "sale-form-data", "dashboard"]) void qc.invalidateQueries({ queryKey: [key] });
    onClose();
  }
  return (
    <EditorDialog title={copy ? "Duplicar aparelho" : "Editar aparelho"} code={!copy && data?.device ? stockCode(data.device) : null} onClose={close}>
      {data?.device
        ? <DeviceForm key={copy ? "copia" : "edicao"} device={data.device} costs={data.costs} copy={copy} onSaved={saved} onClose={close} onDirty={onDirty} onDuplicate={() => { if (discard()) setCopy(true); }} />
        : <p className="p-6 text-sm text-muted-foreground">{isPending ? "Carregando…" : "Não foi possível carregar o aparelho."}</p>}
    </EditorDialog>
  );
}
