import { useState } from "react";
import { Check, ChevronDown, Plus } from "lucide-react";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type SearchOption = { value: string; label: string; hint?: string; search?: string };

/** Lista com busca (cliente, produto, tipo de venda…). Com `onCreate`, o texto digitado pode virar uma opção nova. */
export function SearchSelect({ id, value, options, onChange, onCreate, placeholder = "Selecionar", searchPlaceholder = "Buscar", empty = "Nada encontrado.", disabled, invalid }: {
  id: string; value: string; options: SearchOption[]; onChange: (value: string) => void; onCreate?: (text: string) => void;
  placeholder?: string; searchPlaceholder?: string; empty?: string; disabled?: boolean; invalid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = options.filter((o) => { const hay = `${o.label} ${o.hint ?? ""} ${o.search ?? ""}`.toLowerCase(); return words.every((w) => hay.includes(w)); }).slice(0, 60);
  const selected = options.find((o) => o.value === value);
  const typed = q.trim();
  const canCreate = !!onCreate && !!typed && !options.some((o) => o.label.toLowerCase() === typed.toLowerCase());
  const close = () => { setOpen(false); setQ(""); };
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ(""); }}>
      <PopoverTrigger asChild>
        <button id={id} type="button" role="combobox" aria-expanded={open} aria-invalid={invalid} disabled={disabled}
          className={cn("flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 py-2 text-left text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50", invalid && "border-destructive")}>
          <span className={cn("truncate", !selected && "text-muted-foreground")}>{selected?.label ?? placeholder}</span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[--radix-popover-trigger-width] min-w-64 max-w-[calc(100vw-2rem)] p-0">
        <Command shouldFilter={false}>
          <CommandInput placeholder={searchPlaceholder} value={q} onValueChange={setQ} />
          <CommandList>
            {!canCreate && <CommandEmpty>{empty}</CommandEmpty>}
            {shown.map((o) => (
              <CommandItem key={o.value} value={o.value} onSelect={() => { onChange(o.value); close(); }}>
                <Check className={cn("h-4 w-4 shrink-0", o.value === value ? "opacity-100" : "opacity-0")} />
                <span className="min-w-0"><span className="block break-words">{o.label}</span>{o.hint && <span className="block text-xs text-muted-foreground">{o.hint}</span>}</span>
              </CommandItem>
            ))}
            {canCreate && <CommandItem value="__novo" onSelect={() => { onCreate(typed); close(); }}><Plus className="h-4 w-4 shrink-0" />Usar “{typed}”</CommandItem>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
