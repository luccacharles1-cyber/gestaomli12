import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { signedUrls } from "@/lib/storage";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** Fotos do aparelho ampliadas, inteiras, com navegação entre elas (botões ou setas do teclado). */
export function DevicePhotoViewer({ device, onClose }: { device: { id: string; name: string }; onClose: () => void }) {
  const { store } = useStore();
  const [index, setIndex] = useState(0);
  const { data, isLoading, error } = useQuery({
    queryKey: ["device-photos", store.id, device.id],
    queryFn: async () => {
      const { data, error } = await supabase.from("device_photos").select("id, path").eq("store_id", store.id).eq("device_id", device.id).order("position").order("created_at");
      if (error) throw error;
      const urls = await signedUrls(data.map((p) => p.path));
      return data.flatMap((p) => (urls[p.path] ? [{ id: p.id, url: urls[p.path]! }] : []));
    },
  });
  const photos = data ?? [];
  const many = photos.length > 1;
  const current = photos[Math.min(index, photos.length - 1)];
  const go = (step: number) => { if (many) setIndex((i) => (i + step + photos.length) % photos.length); };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-4xl" onKeyDown={(e) => { if (e.key === "ArrowLeft") go(-1); else if (e.key === "ArrowRight") go(1); }}>
        <DialogHeader>
          <DialogTitle>{device.name}</DialogTitle>
          <DialogDescription aria-live="polite">{photos.length ? `Foto ${Math.min(index, photos.length - 1) + 1} de ${photos.length}` : "Fotos do aparelho"}</DialogDescription>
        </DialogHeader>
        <div className="relative grid h-[65dvh] place-items-center overflow-hidden rounded-lg bg-muted">
          {isLoading ? <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            : error || !current ? <p role="alert" className="p-6 text-center text-sm text-muted-foreground">Não foi possível carregar as fotos.</p>
            : <img key={current.id} src={current.url} alt={`${device.name}, foto ${index + 1}`} className="absolute inset-0 h-full w-full object-contain" />}
          {many && <>
            <Button variant="secondary" size="icon" className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full" aria-label="Foto anterior" onClick={() => go(-1)}><ChevronLeft className="h-5 w-5" /></Button>
            <Button variant="secondary" size="icon" className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full" aria-label="Próxima foto" onClick={() => go(1)}><ChevronRight className="h-5 w-5" /></Button>
          </>}
        </div>
        <div className="flex justify-end"><Button asChild variant="outline"><Link to="/app/estoque/$id" params={{ id: device.id }}>Abrir a ficha</Link></Button></div>
      </DialogContent>
    </Dialog>
  );
}
