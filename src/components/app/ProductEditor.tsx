import { useState, type ReactNode } from "react";
import { ChevronRight, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { centsToInput, formatCents, parseBRLToCents } from "@/lib/money";
import { marginPct, markupPct, parsePct, pctText, saleFromMarkup } from "@/lib/product-price";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Peças da tela de editar no layout do Mercado Phone, usadas por aparelho e por produto. */

/** Janela grande: título no alto, conteúdo com rolagem própria (o formulário traz abas e rodapé). */
export function EditorDialog({ title, code, onClose, children }: { title: string; code?: string | null | undefined; onClose: () => void; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      {/* Clique fora não fecha, para não perder o que foi digitado. */}
      <DialogContent onInteractOutside={(e) => e.preventDefault()} className="flex h-dvh max-w-6xl flex-col gap-0 overflow-hidden p-0 sm:h-[94dvh] sm:w-[95vw] [&>button:last-child]:hidden">
        <div className="flex shrink-0 items-center gap-3 border-b px-4 py-3">
          <DialogTitle className="min-w-0 flex-1 truncate">{title}</DialogTitle>
          <DialogDescription className="sr-only">Altere os dados e toque em Salvar.</DialogDescription>
          {code && <span className="shrink-0 rounded-full border px-3 py-1 text-xs text-muted-foreground">Código {code}</span>}
          <Button type="button" variant="outline" size="icon" className="h-8 w-8 shrink-0 rounded-full" aria-label="Fechar" onClick={onClose}><X className="h-4 w-4" /></Button>
        </div>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export type EditorTab = { key: string; label: string; count?: number | undefined };
export function EditorTabs({ tabs, value, onChange }: { tabs: EditorTab[]; value: string; onChange: (key: string) => void }) {
  return (
    <div role="tablist" className="flex shrink-0 overflow-x-auto border-b px-2 sm:px-4">
      {tabs.map((t) => (
        <button key={t.key} type="button" role="tab" aria-selected={t.key === value} onClick={() => onChange(t.key)}
          className={cn("-mb-px whitespace-nowrap border-b-2 px-3 py-3 text-sm font-semibold", t.key === value ? "border-gold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
          {t.label}{!!t.count && <span className="ml-1.5 rounded bg-gold-soft px-1.5 py-0.5 text-xs">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Seção que abre e fecha; fechada, mostra o resumo do que está preenchido. */
export function EditSection({ title, summary, open, onToggle, children }: { title: string; summary: Array<string | null | undefined | false>; open: boolean; onToggle: () => void; children: ReactNode }) {
  const filled = summary.filter(Boolean);
  return (
    <section className="rounded-xl border bg-card">
      <button type="button" aria-expanded={open} onClick={onToggle} className={cn("flex w-full items-start gap-3 px-4 py-3 text-left", open && "border-b")}>
        <ChevronRight className={cn("mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90 text-gold")} />
        <span className="min-w-0">
          <span className="block text-sm font-semibold">{title}</span>
          {!open && <span className="mt-0.5 block break-words text-sm text-muted-foreground">{filled.length ? filled.join(" · ") : "Nada preenchido"}</span>}
        </span>
      </button>
      {open && <div className="grid gap-4 p-4 sm:grid-cols-4">{children}</div>}
    </section>
  );
}

/** Campo da seção: ocupa 1, 2 ou as 4 colunas. */
export function EditField({ label, id, required, span = 1, hint, children }: { label: string; id: string; required?: boolean; span?: 1 | 2 | 4; hint?: string; children: ReactNode }) {
  return (
    <div className={cn("min-w-0 space-y-1.5", span === 2 && "sm:col-span-2", span === 4 && "sm:col-span-4")}>
      <Label htmlFor={id}>{label}{required && <span className="ml-0.5 text-destructive" aria-hidden>*</span>}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Quadro lateral: custo, venda, mark-up, lucro e margem. Sem permissão de custos, só o valor de venda. */
export function PricePanel({ cost, sale, extraCents = 0, showCost, onCost, onSale, children }: { cost: string; sale: string; extraCents?: number; showCost: boolean; onCost: (v: string) => void; onSale: (v: string) => void; children?: ReactNode }) {
  const [draft, setDraft] = useState<string | null>(null);
  const total = (parseBRLToCents(cost) ?? 0) + extraCents;
  const saleCents = parseBRLToCents(sale) ?? 0;
  const margin = marginPct(total, saleCents);
  const known = total > 0 && saleCents > 0;
  return (
    <aside className="rounded-xl border bg-card p-4 lg:sticky lg:top-0">
      <h2 className="mb-3 text-sm font-semibold">{showCost ? "Preço e margem" : "Preço"}</h2>
      <div className="grid grid-cols-2 gap-3">
        {showCost && <div className="space-y-1.5"><Label htmlFor="ed-cost">Valor de custo</Label><Input id="ed-cost" inputMode="decimal" className="text-right tabular-nums" value={cost} onChange={(e) => onCost(e.target.value)} /></div>}
        <div className={cn("space-y-1.5", !showCost && "col-span-2")}><Label htmlFor="ed-sale">Valor de venda</Label><Input id="ed-sale" inputMode="decimal" className="text-right tabular-nums" value={sale} onChange={(e) => onSale(e.target.value)} /></div>
        {showCost && (
          <div className="col-span-2 space-y-1.5">
            <Label htmlFor="ed-markup">Mark-up (%)</Label>
            <Input id="ed-markup" inputMode="decimal" className="text-right tabular-nums" disabled={total <= 0} value={draft ?? (known ? pctText(markupPct(total, saleCents)) : "")}
              onChange={(e) => { setDraft(e.target.value); const p = parsePct(e.target.value); if (p != null) onSale(centsToInput(saleFromMarkup(total, p))); }} onBlur={() => setDraft(null)} />
            <p className="text-xs text-muted-foreground">Ao mudar o mark-up, o valor de venda é recalculado.</p>
          </div>
        )}
        {children}
      </div>
      {showCost && (
        <dl className="mt-4 space-y-1 text-sm">
          {extraCents > 0 && <div className="flex justify-between"><dt className="text-muted-foreground">Frete e outros custos</dt><dd className="tabular-nums">{formatCents(extraCents)}</dd></div>}
          <div className="flex justify-between"><dt className="text-muted-foreground">Lucro</dt><dd className={cn("font-semibold tabular-nums", known && saleCents < total && "text-destructive")}>{known ? formatCents(saleCents - total) : "—"}</dd></div>
          <div className="flex justify-between"><dt className="text-muted-foreground">Margem sobre a venda</dt><dd className="font-semibold tabular-nums">{known ? `${pctText(margin)}%` : "—"}</dd></div>
          {known && <div className="pt-2" aria-hidden>
            <div className="flex h-2 overflow-hidden rounded-full bg-muted-foreground/40"><div className="ml-auto bg-success" style={{ width: `${Math.max(0, Math.min(100, margin ?? 0))}%` }} /></div>
            <div className="mt-1 flex justify-between text-xs text-muted-foreground"><span>Custo</span><span>Lucro</span></div>
          </div>}
        </dl>
      )}
    </aside>
  );
}

export function EditorFooter({ busy, saveLabel = "Salvar", canSave = true, dirty, onClose, children }: { busy: boolean; saveLabel?: string; canSave?: boolean; dirty: boolean; onClose?: (() => void) | undefined; children?: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-t bg-background px-4 py-3">
      <Button type="submit" disabled={busy || !canSave}>{busy ? "Salvando…" : saveLabel}</Button>
      {children}
      {onClose && <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Fechar</Button>}
      {dirty && <span className="text-xs text-muted-foreground">Alterações não salvas</span>}
    </div>
  );
}
