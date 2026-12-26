import { AlertCircle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

export function MdmLoading() {
  return (
    <div className="grid min-h-[40vh] place-items-center" role="status" aria-label="Carregando">
      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
    </div>
  );
}

export function MdmLoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="mx-auto max-w-lg rounded-xl border bg-card p-6 text-center">
      <AlertCircle className="mx-auto h-6 w-6 text-destructive" />
      <p className="mt-2 font-semibold">Não foi possível carregar o MDM.</p>
      <p className="mt-1 text-sm text-muted-foreground">{(error as Error | null)?.message}</p>
      <Button className="mt-4" onClick={onRetry}>Tentar novamente</Button>
    </div>
  );
}
