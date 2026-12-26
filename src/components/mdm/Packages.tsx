import { useState } from "react";
import { Loader2, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatCents } from "@/lib/money";
import type { MdmPlan } from "@/lib/mdm";
import { MAX_QUANTITY, packageTerms, packagesFor, quote, tiers, type PayMethod } from "@/lib/mdm-packages";
import { cn } from "@/lib/utils";

export type PackageChoice = { term: number; qty: number; method: PayMethod };
const certs = (n: number) => `${n} ${n === 1 ? "certificado" : "certificados"}`;

/** Compra de certificados: prazo, pacote ou quantidade, forma de pagamento e total. */
export function Packages({ plans, feePct, maxInstallments, initial, busy, disabled, action, note, onSubmit }: {
  plans: MdmPlan[]; feePct: number; maxInstallments: number; initial?: PackageChoice | undefined; busy: boolean; disabled: boolean;
  action: (c: PackageChoice) => string; note: string; onSubmit: (c: PackageChoice) => void;
}) {
  const terms = packageTerms(plans);
  const [term, setTerm] = useState(initial && terms.includes(initial.term) ? initial.term : terms[0]!);
  const packs = packagesFor(plans, term);
  const [text, setText] = useState(String(initial?.qty ?? packs.find((p) => p.recommended)?.device_limit ?? packs[0]!.device_limit));
  const [method, setMethod] = useState<PayMethod>(initial?.method ?? "pix");
  const qty = Number(text);
  const q = quote(packs, qty, feePct, maxInstallments);
  const bands = tiers(packs);
  const first = bands[0]!, last = bands.at(-1)!;
  const step = (d: number) => setText(String(Math.min(MAX_QUANTITY, Math.max(1, (qty || 0) + d))));
  const picked = "border-2 border-gold bg-gold-soft/20";

  return (
    <section className="space-y-5 rounded-2xl border bg-card p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-xl font-semibold">Comprar certificados</h2>
        <div className="flex rounded-lg border p-1" role="group" aria-label="Validade">
          {terms.map((t) => (
            <button key={t} type="button" aria-pressed={t === term} onClick={() => setTerm(t)}
              className={cn("rounded-md px-3 py-1.5 text-sm font-medium transition-colors", t === term ? "bg-gold text-gold-foreground" : "text-muted-foreground hover:text-foreground")}>{t} meses</button>
          ))}
        </div>
      </div>
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Cada certificado cobre 1 iPhone por {term} meses. {bands.length > 1 ? `Avulso sai por ${formatCents(first.unit)}; a partir de ${packs.find((p) => quote(packs, p.device_limit!, 0, 1)!.unit === last.unit)!.device_limit}, por ${formatCents(last.unit)} cada.` : `Cada um sai por ${formatCents(first.unit)}.`} Pagamento único, sem mensalidade.
        </p>
        <ul className="flex flex-wrap gap-2" aria-label="Preço por quantidade">
          {bands.map((b) => <li key={b.label} className="rounded-full border px-3 py-1 text-xs"><b className="font-semibold">{b.label}</b> · {formatCents(b.unit)} cada</li>)}
        </ul>
      </div>

      <div className="grid gap-3 pt-2 sm:grid-cols-2 lg:grid-cols-5" role="group" aria-label="Pacotes">
        {packs.map((p) => {
          const n = p.device_limit!;
          const x = quote(packs, n, feePct, maxInstallments)!;
          return (
            <button key={p.id} type="button" aria-pressed={n === qty} onClick={() => setText(String(n))}
              className={cn("relative rounded-xl border p-4 text-left transition-colors hover:border-gold/60", n === qty && picked)}>
              {p.recommended && <span className="absolute -top-2.5 left-3 rounded-full bg-gold px-2.5 py-0.5 text-[11px] font-semibold text-gold-foreground">Recomendado</span>}
              <span className="block text-[11px] uppercase tracking-wider text-muted-foreground">{n === 1 ? "Individual" : "Pacote"}</span>
              <span className="mt-1 block font-display text-3xl font-bold tabular-nums">{n}</span>
              <span className="block text-sm text-muted-foreground">{n === 1 ? "certificado" : "certificados"}</span>
              <span className="mt-2 block font-display text-xl font-semibold tabular-nums">{formatCents(x.total)}</span>
              <span className="block text-xs text-muted-foreground">{formatCents(x.unit)} cada</span>
              <span className={cn("mt-2 inline-block rounded-md px-2 py-0.5 text-xs font-medium", x.savings > 0 ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-muted text-muted-foreground")}>{x.savings > 0 ? `Economize ${formatCents(x.savings)}` : "Preço avulso"}</span>
              <span className="mt-2 block text-xs text-muted-foreground">ou {x.installments > 1 ? `${x.installments}x de ` : ""}{formatCents(x.installment)} no cartão</span>
            </button>
          );
        })}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="pack-qty">Outra quantidade</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="icon" aria-label="Diminuir" disabled={qty <= 1} onClick={() => step(-1)}><Minus className="h-4 w-4" /></Button>
          <Input id="pack-qty" inputMode="numeric" className="w-20 text-center font-semibold tabular-nums" value={text} onChange={(e) => setText(e.target.value.replace(/\D/g, "").slice(0, 4))} />
          <Button type="button" variant="outline" size="icon" aria-label="Aumentar" disabled={qty >= MAX_QUANTITY} onClick={() => step(1)}><Plus className="h-4 w-4" /></Button>
          <span className="text-sm text-muted-foreground">{q ? `${formatCents(q.unit)} cada` : `Escolha de 1 a ${MAX_QUANTITY}.`}</span>
        </div>
      </div>

      {q && (
        <>
          <div className="grid gap-3 sm:grid-cols-2" role="group" aria-label="Forma de pagamento">
            {([["pix", "Pix", "Sem taxa", q.total], ["cartao", "Cartão de crédito", `${q.installments > 1 ? `Em até ${q.installments}x de ${formatCents(q.installment)}` : "À vista"} · taxa do cartão inclusa`, q.card]] as const).map(([k, label, hint, cents]) => (
              <button key={k} type="button" aria-pressed={method === k} onClick={() => setMethod(k)} className={cn("flex items-center justify-between gap-3 rounded-xl border p-4 text-left", method === k && picked)}>
                <span><span className="block font-medium">{label}</span><span className="block text-xs text-muted-foreground">{hint}</span></span>
                <span className="font-semibold tabular-nums">{formatCents(cents)}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-4 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-[11px] uppercase tracking-wider text-muted-foreground">Total</p>
              <p className="flex flex-wrap items-center gap-2"><span className="font-display text-3xl font-bold tabular-nums">{formatCents(method === "pix" ? q.total : q.card)}</span>
                {q.savings > 0 && <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">Economia de {formatCents(q.savings)}</span>}</p>
              <p className="text-sm text-muted-foreground">{certs(qty)} de {term} meses · {method === "pix" ? "Pix" : "Cartão"}</p>
            </div>
            <Button size="lg" className="bg-gold font-semibold text-gold-foreground hover:bg-gold/90 sm:min-w-56" disabled={disabled || busy} onClick={() => onSubmit({ term, qty, method })}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : action({ term, qty, method })}
            </Button>
          </div>
        </>
      )}
      <p className="text-xs text-muted-foreground">{note}</p>
    </section>
  );
}
