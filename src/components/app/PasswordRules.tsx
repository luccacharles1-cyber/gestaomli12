import { Check, Circle } from "lucide-react";
import { PASSWORD_RULES } from "@/lib/password-policy";

/** Requisitos da senha, marcados enquanto a pessoa digita. */
export function PasswordRules({ password, id }: { password: string; id?: string }) {
  return (
    <ul id={id} className="space-y-0.5 text-xs" aria-live="polite">
      {PASSWORD_RULES.map((r) => {
        const ok = r.ok(password);
        return (
          <li
            key={r.id}
            className={
              ok
                ? "flex items-center gap-1.5 text-success"
                : "flex items-center gap-1.5 text-muted-foreground"
            }
          >
            {ok ? (
              <Check className="h-3 w-3" aria-hidden />
            ) : (
              <Circle className="h-3 w-3" aria-hidden />
            )}
            <span>{r.label}</span>
            <span className="sr-only">{ok ? "(atendido)" : "(falta)"}</span>
          </li>
        );
      })}
    </ul>
  );
}
