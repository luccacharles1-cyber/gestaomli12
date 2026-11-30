# MLI AI Admin 1.0 — Fase 2 (base segura)

## Onde o agente roda
- **Função:** TanStack Start `createServerFn` (`src/lib/ai.functions.ts`: `aiStatus`, `aiSend`, `aiContinue`, `aiDecideRequest`).
- **Na Netlify:** o build com preset `netlify` empacota todas as funções do servidor numa **função síncrona da Netlify** (`.netlify/functions-internal/server`, AWS Lambda). Não é Edge Function nem Background Function.
- **Limite a conferir no plano:** funções síncronas têm 10 s por padrão (pode ser aumentado em planos pagos; confira no painel da Netlify). O agente trabalha em **etapas** de até `AI_ADMIN_STEP_BUDGET_MS` (padrão 9000 ms): se não terminar, grava o progresso e responde `done:false`; a tela chama `aiContinue`. Se o plano permitir mais tempo, aumente essa variável.

## Variáveis de ambiente (somente servidor)
| Nome | Obrigatória | Para quê |
|---|---|---|
| `ANTHROPIC_API_KEY` | sim | Chave da Claude API. Sem ela, o agente responde "Claude API ainda não configurada". |
| `AI_ADMIN_MODEL` | não | Modelo (padrão `claude-opus-5-5`). |
| `AI_ADMIN_EFFORT` | não | `low`, `medium` (padrão) ou `high`. |
| `AI_ADMIN_STEP_BUDGET_MS` | não | Tempo máximo por etapa (padrão 9000). |
| `AI_ADMIN_MAX_ITERATIONS` | não | Chamadas ao modelo por etapa (padrão 4). |
| `AI_ADMIN_MAX_TOKENS` | não | Tokens de saída por chamada (padrão 4096). |
Também usa as já existentes: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` e, para o status do Mercado Phone, `MERCADO_PHONE_*`.

## Autenticação e permissões
- Usuário autenticado por `requireSupabaseAuth`; cada leitura usa o cliente do usuário (RLS).
- Nova permissão **`use_ai`** (`store_members.can_use_ai`, proprietário sempre tem). Ligada em Configurações → Equipe ("Usar o MLI AI Admin"). Convites ainda não carregam essa permissão (como "Atender conversas").
- O proprietário liga o agente por loja em `ai_settings.enabled` e define `daily_token_limit` (padrão 200.000 tokens/dia).

## Modo supervisionado
- Ferramentas de leitura: `resumo_vendas`, `retornos_crm`, `status_integracoes`.
- Única escrita: `propor_alteracao` → `ai_request_create` (pedido **pendente**). Aprovação: `ai_request_decide` (proprietário ou gerente de equipe; quem pediu não aprova o próprio, salvo proprietário). Execução: fase 5.
- Mensagens guardadas como vieram (`ai_messages`, append-only), auditoria em `ai_audit_log`, uso em `ai_usage_daily`.
- Fallback em recusa: `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`).
