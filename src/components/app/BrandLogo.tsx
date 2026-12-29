import { useId } from "react";
import { cn } from "@/lib/utils";

/**
 * Símbolo da marca: o "M" amarelo em faixas dobradas (mesmo desenho de assets/logo-m.svg, usado nos ícones).
 * Os ids do SVG são únicos por instância, para dois logos na mesma página não se misturarem.
 */
export function BrandMark({ className }: { className?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox="64 64 384 384" aria-hidden="true" className={cn("h-8 w-8 shrink-0", className)}>
      <defs>
        <clipPath id={`${id}-cut`}><path d="M0 0H512L512 590.8 0 78.8Z" /></clipPath>
        <filter id={`${id}-shade`} filterUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
          <feDropShadow dx="0" dy="3" stdDeviation="5" floodColor="#7a4b00" floodOpacity="0.28" />
        </filter>
      </defs>
      <g transform="translate(0 8)">
        <rect x="79" y="97" width="86" height="301" rx="43" fill="#F5B301" />
        <rect x="347" y="97" width="86" height="301" rx="43" fill="#F5B301" />
        <path d="M122 140L256 274" stroke="#FFC20E" strokeWidth="86" strokeLinecap="round" filter={`url(#${id}-shade)`} />
        <g clipPath={`url(#${id}-cut)`}>
          <path d="M390 140L190 340" stroke="#FFC20E" strokeWidth="86" strokeLinecap="round" filter={`url(#${id}-shade)`} />
        </g>
      </g>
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
