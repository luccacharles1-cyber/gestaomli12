// MLI AI Admin — configuração do agente. SOMENTE SERVIDOR.
// A chave da Anthropic vem de ANTHROPIC_API_KEY (nunca VITE_*, nunca no navegador, nunca em logs).

export type AiConfig = {
  configured: boolean;     // há chave no servidor
  model: string;
  effort: "low" | "medium" | "high";
  stepBudgetMs: number;    // tempo máximo de uma etapa (uma chamada da função do servidor)
  maxIterations: number;   // chamadas ao modelo por etapa
  maxTokens: number;
};

const EFFORTS = new Set(["low", "medium", "high"]);

export function aiConfig(env: Record<string, string | undefined> = process.env): AiConfig {
  const n = (v: string | undefined, def: number, min: number, max: number) => {
    const x = Number(v);
    return Number.isFinite(x) && x >= min && x <= max ? Math.floor(x) : def;
  };
  const effort = env["AI_ADMIN_EFFORT"] ?? "medium";
  return {
    configured: Boolean(env["ANTHROPIC_API_KEY"]),
    model: env["AI_ADMIN_MODEL"] || "claude-opus-5-5",
    effort: (EFFORTS.has(effort) ? effort : "medium") as AiConfig["effort"],
    // Padrão pensado para funções síncronas da Netlify (10 s por padrão; até 26 s se configurado).
    stepBudgetMs: n(env["AI_ADMIN_STEP_BUDGET_MS"], 9000, 3000, 870000),
    maxIterations: n(env["AI_ADMIN_MAX_ITERATIONS"], 4, 1, 20),
    maxTokens: n(env["AI_ADMIN_MAX_TOKENS"], 4096, 512, 32000),
  };
}
