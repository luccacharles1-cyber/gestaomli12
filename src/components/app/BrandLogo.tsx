import { cn } from "@/lib/utils";

/** Símbolo da marca (quatro blocos dourados) + "Gestão MLI". */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={cn("h-8 w-8 shrink-0", className)}>
      <rect x="2" y="2" width="13" height="13" rx="3.5" fill="var(--sidebar-primary)" />
      <rect x="17" y="2" width="13" height="13" rx="3.5" fill="var(--sidebar-primary)" opacity="0.82" />
      <rect x="2" y="17" width="13" height="13" rx="3.5" fill="var(--sidebar-primary)" opacity="0.82" />
      <rect x="17" y="17" width="13" height="13" rx="3.5" fill="var(--sidebar-primary)" />
    </svg>
  );
}

export function BrandLogo({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <BrandMark />
      <span className="font-display text-lg font-semibold tracking-tight text-sidebar-accent-foreground">Gestão MLI</span>
    </span>
  );
}
