# MLI Gestão — instruções para o Claude Code

Sistema de gestão para lojas Apple (estoque por IMEI, PDV, financeiro, CRM, avaliações,
equipe e atendimento por WhatsApp). Interface e textos em **português do Brasil**.

As regras de arquitetura estão em @AGENTS.md — siga-as sempre.

## Comandos (gerenciador: Bun)

- `bun install` — dependências (lockfile em texto: `bun.lock`)
- `bun run dev` — servidor local em http://localhost:8080
- `bun run test` — Vitest (rode antes de cada commit)
- `./node_modules/.bin/tsc --noEmit -p .` — checagem de tipos
- `bun run build` — build de produção (`NITRO_PRESET` escolhe o destino; padrão Cloudflare)
- `bun run db:migrate` — aplica `drizzle/migrations` no banco de `DATABASE_URL`

## Regras de trabalho

- Preserve o visual: layout, cores (`src/styles.css`), tipografia, componentes e o uso no celular.
  Mudanças visuais só quando pedidas.
- Isolamento entre lojas é feito por RLS no Postgres, nunca por filtros na interface.
- Banco: nunca edite uma migração já aplicada. Crie o próximo arquivo numerado em
  `drizzle/migrations/` e acrescente a entrada correspondente em `meta/_journal.json`.
- Vendas, recebimentos, convites e WhatsApp passam pelas funções security-definer do banco;
  não grave essas tabelas direto pelo cliente.
- Segredos ficam no `.env` (nunca versionado). Novas variáveis entram em `.env.example` só pelo nome.
- Não há mais dependência do Lovable: não reintroduza pacotes `@lovable.dev/*`.
- Trabalhe em branch separada; não faça push direto na branch de produção sem pedido.

## Mapa rápido

- `src/routes/` — páginas (TanStack Router, arquivos). Sub-páginas de lista usam `rota_.sub.tsx`.
- `src/lib/*.functions.ts` — server functions; `*.server.ts` só roda no servidor.
- `src/integrations/supabase/` — clientes Supabase (navegador, servidor com RLS, admin).
- `src/routes/api/public/whatsapp/webhook.ts` + `src/lib/whatsapp-meta.ts` — webhook da Meta.
- `drizzle/migrations/` — esquema, RLS e funções do banco.
