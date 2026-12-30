import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { formatCents } from "@/lib/money";

/** Peças do formulário de venda, usadas em Nova venda e em Editar venda. */
export const hasInstallments = (method: string) => method === "cartao_credito" || method === "crediario";

export function Section({ title, id, action, children }: { title: string; id?: string; action?: ReactNode; children: ReactNode }) {
  return <section {...(id ? { id } : {})} className="rounded-xl border bg-card"><div className="flex items-center justify-between gap-2 border-b px-5 py-3"><h2 className="font-semibold">{title}</h2>{action}</div><div className="p-5">{children}</div></section>;
}

export function Field({ label, id, required, className, children }: { label: string; id: string; required?: boolean; className?: string; children: ReactNode }) {
  return <div className={cn("min-w-0 space-y-1.5", className)}><Label htmlFor={id}>{required && <span className="mr-0.5 text-destructive" aria-hidden>*</span>}{label}</Label>{children}</div>;
}

export function Total({ icon, label, cents, alert }: { icon: ReactNode; label: string; cents: number | null; alert?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg border bg-card p-2 sm:p-3">
      <span className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-md bg-success/15 text-success sm:flex">{icon}</span>
      <div className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className={cn("truncate text-sm font-semibold tabular-nums sm:text-lg", alert && "text-destructive")}>{cents == null ? "Não informado" : formatCents(cents)}</dd></div>
    </div>
  );
}
