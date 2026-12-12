import { Fragment, useMemo } from "react";
import { parseLegalMarkdown, type Inline } from "@/lib/legal";
import { cn } from "@/lib/utils";

/** Texto jurídico renderizado como elementos React (nunca HTML bruto). Trechos [PENDENTE] ficam destacados. */
export function LegalText({ content, className }: { content: string; className?: string }) {
  const blocks = useMemo(() => parseLegalMarkdown(content), [content]);
  return (
    <div className={cn("space-y-3 text-sm leading-relaxed", className)}>
      {blocks.map((b, i) => {
        if ("items" in b) {
          const List = b.type;
          return (
            <List key={i} className={cn("space-y-1 pl-5", b.type === "ul" ? "list-disc" : "list-decimal")}>
              {b.items.map((it, j) => <li key={j}><Inlines parts={it} /></li>)}
            </List>
          );
        }
        if (b.type === "h1") return <h2 key={i} className="pt-2 text-xl font-semibold"><Inlines parts={b.content} /></h2>;
        if (b.type === "h2") return <h3 key={i} className="pt-3 text-base font-semibold"><Inlines parts={b.content} /></h3>;
        if (b.type === "h3") return <h4 key={i} className="pt-2 text-sm font-semibold"><Inlines parts={b.content} /></h4>;
        return <p key={i}><Inlines parts={b.content} /></p>;
      })}
    </div>
  );
}

function Inlines({ parts }: { parts: Inline[] }) {
  return (
    <>
      {parts.map((p, i) => {
        const node = p.bold ? <strong>{p.text}</strong> : p.text;
        return p.pending
          ? <mark key={i} className="rounded bg-gold-soft px-1 text-foreground ring-1 ring-gold/40">{node}</mark>
          : <Fragment key={i}>{node}</Fragment>;
      })}
    </>
  );
}
