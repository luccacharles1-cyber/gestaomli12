import { AlertCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { REWARD_LABEL, REWARD_TONE, type RewardStatus } from "@/lib/referral";
import { cn } from "@/lib/utils";

export function RewardBadge({ status }: { status: RewardStatus | null }) {
  if (!status) return <span className="text-muted-foreground">—</span>;
  return <Badge variant="outline" className={cn("whitespace-nowrap", REWARD_TONE[status])}>{REWARD_LABEL[status]}</Badge>;
}

export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="mx-auto max-w-lg rounded-xl border bg-card p-6 text-center">
      <AlertCircle className="mx-auto h-6 w-6 text-destructive" aria-hidden="true" />
      <p className="mt-2 font-semibold">Não foi possível carregar.</p>
      <p className="mt-1 text-sm text-muted-foreground">{(error as Error | null)?.message}</p>
      <Button className="mt-4" onClick={onRetry}>Tentar novamente</Button>
    </div>
  );
}
