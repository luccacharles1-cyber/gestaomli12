# MLI Gestão — instruções para o Claude Code

Sistema de gestão para lojas Apple (estoque por IMEI, PDV, financeiro, CRM, avaliações,
equipe e atendimento por WhatsApp). Interface e textos em **português do Brasil**.

As regras de arquitetura estão em @AGENTS.md — siga-as sempre.

## Comandos (gerenciador: Bun)

- `bun install` — dependências (lockfile em texto: `bun.lock`)
- `bun run dev` — servidor local em http://localhost:8080
- `bun run test` — Vitest (rode antes de cada commit)
- `./node_modules/.bin/tsc --noEmit -p .` — checagem de tipos
- `bun run lint` — ESLint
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

## Rigor de produção (vale para toda alteração)

1. **Entenda antes de alterar.** Leia estas instruções e o AGENTS.md, os arquivos envolvidos, suas dependências e os
   fluxos afetados. Não invente tabelas, colunas, funções, endpoints ou variáveis de ambiente: confirme no projeto, no
   banco ou na documentação oficial. Falta informação indispensável → pergunte; escolhas rotineiras → decida.
2. **Altere com precisão.** Edite os arquivos existentes e corrija a causa, não o sintoma. Sem funções duplicadas,
   soluções provisórias, mudanças fora do pedido ou reescritas desnecessárias. Preserve funcionalidades, dados e
   alterações ainda não commitadas.
3. **Confira as integrações.** Interface, servidor, banco, permissões e serviços externos do fluxo tocado; erros,
   entradas inválidas, respostas vazias e falhas de rede quando relevantes. Em financeiro e estoque: execução duplicada
   (idempotência) e consistência dos dados.
4. **Preserve a segurança.** Permissão validada no servidor e no banco, nunca só escondendo botão. Isolamento entre
   lojas e usuários. Segredos, tokens e chaves privilegiadas fora do frontend, dos logs e do Git. Nunca desative
   autenticação, RLS ou verificações para algo passar.
5. **Teste antes de concluir.** Rode o que for pertinente: tipos, lint, testes e build. Bug corrigido → teste de
   regressão quando viável. Mudança de comportamento → cenários de sucesso, falha e falta de permissão. Com acesso ao
   navegador, confira o fluxo na interface (build verde não prova que o fluxo funciona). Use ambiente e dados de teste:
   sem cobranças, mensagens reais ou alteração de dados de clientes sem autorização.
6. **Corrija e valide de novo.** Falhou → investigue, corrija e repita as verificações afetadas. Nunca apague testes,
   afrouxe validações ou esconda erros. Separe o que a alteração causou do que já existia. Bloqueio (acesso,
   dependência externa, informação) → descreva exatamente o que impediu; sem tentativas indefinidas nem "resolvido" sem
   evidência.
7. **Revise a entrega.** Leia o diff completo: imports, chamadas, contratos de dados, migrações e compatibilidade.
   Avalie o efeito em login, vendas, estoque, financeiro e MDM conforme o escopo. Sem código de depuração nem
   arquivos temporários.
8. **Publique com cuidado.** Diferencie implementado localmente, testado, commitado e publicado; enviar para uma
   branch não é publicar. Siga a autorização dada para commit, merge e deploy. Mudança destrutiva ou migração com risco
   de perda de dados → explique o impacto e peça autorização antes.
9. **Senha (Supabase Auth).** Configuração informada pelo dono em 28/12/2026: mínimo de 8 caracteres, com letra
   maiúscula, minúscula e número (o Supabase conta só A–Z, a–z, 0–9). As telas de cadastro e de nova senha (recuperação;
   não há tela separada de troca) usam `src/lib/password-policy.ts`; mudou no painel → mude lá. A proteção contra senhas
   vazadas está **desligada** (exige plano Pro): não diga que está ativa.
10. **Relate com precisão**, em poucas linhas: o que foi alterado; o que foi testado e o resultado; o que não pôde ser
    verificado; pendências de configuração ou publicação. Nunca "sem erros", "100% seguro" ou "tudo funcionando" sem
    dizer o que foi verificado. Não passe ao dono correções locais que você mesmo consegue fazer; continue até concluir
    o escopo autorizado ou achar um bloqueio concreto.

11. **Segurança das APIs** (toda API criada ou alterada):
    - Rota privada exige autenticação validada no servidor (server fns: `requireSupabaseAuth`, que confere o token
      com `getClaims`). Autorização em cada operação: trocar um ID na requisição nunca alcança outra loja.
    - `store_id`, `user_id`, perfil ou privilégio vindos do frontend só valem depois de conferidos no servidor/banco
      (`is_store_member`, `has_store_permission`, `is_store_owner`, `is_platform_admin`) com o cliente do usuário.
    - Chaves de serviços externos e a `service_role` só no backend, nunca no frontend, no Git ou em logs. A
      `service_role` ignora RLS: antes de usá-la, confira permissão e vínculo e filtre por `store_id`.
    - Confira a RLS das tabelas expostas. Valide as entradas (zod), limite os campos alteráveis, use consultas
      parametrizadas (nunca SQL ou filtro PostgREST montado com texto do usuário sem sanitizar).
    - Limite de requisições e proteção contra tentativas repetidas onde fizer sentido (login: limites do Supabase
      Auth + hCaptcha quando `VITE_HCAPTCHA_SITE_KEY` estiver configurada; IA: `ai_track_usage`).
    - Webhooks: autenticidade conforme o provedor (assinatura/token, comparação em tempo constante) e
      idempotência, sobretudo em pagamentos; valor de pagamento confirmado na API do provedor.
    - Tarefas agendadas autenticadas: nenhuma rota fica pública só porque um agendador a chama (Netlify
      scheduled functions não têm URL pública; a Edge Function `mercado-phone-sync` exige `x-cron-token` do Vault).
    - Comandos MDM: permissão do operador e vínculo do aparelho com a loja conferidos antes; ação registrada sem
      segredos. O único comando é bloquear/desbloquear iPhone (0070), sempre pedido por uma pessoa.
    - Responda só o necessário; erros sem detalhes internos. HTTPS sempre; CORS só para origens necessárias (hoje
      nenhuma resposta libera outra origem) — CORS não substitui autenticação.
    - Teste sem autenticação, com token inválido, sem permissão e tentando outra loja. Antes de mudar como uma
      integração legítima se autentica, confirme como ela chama hoje, para não quebrá-la.

Ponto de atenção com as regras acima: "Vendas, recebimentos… não grave essas tabelas direto pelo cliente" tem uma
exceção existente — o Financeiro grava direto lançamento manual, transferência e baixa, e o gatilho
`financial_entries_client_guard` (0064) limita a isso. Não amplie essa exceção.

## Mapa rápido

- `src/routes/` — páginas (TanStack Router, arquivos). Sub-páginas de lista usam `rota_.sub.tsx`.
- `src/lib/*.functions.ts` — server functions; `*.server.ts` só roda no servidor.
- `src/integrations/supabase/` — clientes Supabase (navegador, servidor com RLS, admin).
- `src/routes/api/public/whatsapp/webhook.ts` + `src/lib/whatsapp-meta.ts` — webhook da Meta.
- `drizzle/migrations/` — esquema, RLS e funções do banco.
